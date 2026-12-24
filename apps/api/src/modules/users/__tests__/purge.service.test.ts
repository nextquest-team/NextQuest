import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  db,
  users,
  gdprRequests,
  sessions,
  verificationTokens,
  games,
  conversations,
  conversationMembers,
  messages,
} from "@nextquest/db";
import { eq, isNotNull, isNull, sql } from "drizzle-orm";
import { drainBackgroundJobs } from "../../../lib/background.js";
import { setMailTransportForTests } from "../../../lib/mail/mailer.js";
import { MemoryMailTransport } from "../../../lib/mail/memory.transport.js";

vi.mock("../../../lib/storage.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/storage.js")>();
  return { ...actual, purgeUserStorage: vi.fn(async () => undefined) };
});

import { purgeUserStorage, StorageError } from "../../../lib/storage.js";
import { purgeExpiredAccounts } from "../purge.service.js";
import { softDeleteAccount, restoreAccount } from "../account-deletion.service.js";

// Meme fabrique que les autres fichiers du dossier : email/username uniques,
// hash bidon (jamais verifie dans ces tests).
async function createTestUser(overrides: Record<string, unknown> = {}) {
  const [user] = await db
    .insert(users)
    .values({
      email: `purge-${Date.now()}-${Math.random()}@test.com`,
      username: `purge${Date.now()}${Math.floor(Math.random() * 1000)}`,
      passwordHash: "argon2id$dummy",
      ...overrides,
    })
    .returning();
  return user;
}

let mail: MemoryMailTransport;

beforeEach(async () => {
  vi.clearAllMocks();
  vi.mocked(purgeUserStorage).mockReset().mockResolvedValue(undefined);
  mail = new MemoryMailTransport();
  setMailTransportForTests(mail);
  await db.delete(messages);
  await db.delete(conversationMembers);
  await db.delete(conversations);
  await db.delete(games);
  await db.delete(verificationTokens);
  await db.delete(gdprRequests);
  await db.delete(sessions);
  await db.delete(users);
});

afterEach(async () => {
  await drainBackgroundJobs();
  setMailTransportForTests(null);
  delete process.env.ACCOUNT_PURGE_GRACE_DAYS;
});

const expire = (id: string) =>
  db.update(users).set({ deletedAt: new Date(Date.now() - 31 * 86400000) }).where(eq(users.id, id));

describe("purgeExpiredAccounts", () => {
  it("purge les comptes echus : storage d'abord, gdpr completed, puis DELETE cascade", async () => {
    const user = await createTestUser();
    await softDeleteAccount(user.id);
    await db.update(users).set({ deletedAt: new Date(Date.now() - 31 * 86400000) }).where(eq(users.id, user.id));

    const summary = await purgeExpiredAccounts();

    expect(summary).toEqual({ purged: 1, skipped: 0 });
    expect(purgeUserStorage).toHaveBeenCalledWith(user.id);
    expect(await db.select().from(users).where(eq(users.id, user.id))).toHaveLength(0);
    // La trace gdpr survit avec user_id passe a null (SET NULL) et statut completed
    const traces = await db.select().from(gdprRequests).where(isNull(gdprRequests.userId));
    expect(traces).toHaveLength(1);
    expect(traces[0].status).toBe("completed");
    expect(traces[0].processedAt).not.toBeNull();
  });

  it("ne touche pas aux comptes encore en grace ni aux comptes actifs", async () => {
    await createTestUser(); // compte actif temoin, jamais purge
    const inGrace = await createTestUser();
    await softDeleteAccount(inGrace.id);

    const summary = await purgeExpiredAccounts();

    expect(summary).toEqual({ purged: 0, skipped: 0 });
    expect(await db.select().from(users)).toHaveLength(2);
    expect(purgeUserStorage).not.toHaveBeenCalled();
  });

  it("skip (et conserve) un compte dont la purge storage echoue", async () => {
    const user = await createTestUser();
    await softDeleteAccount(user.id);
    await db.update(users).set({ deletedAt: new Date(Date.now() - 31 * 86400000) }).where(eq(users.id, user.id));
    vi.mocked(purgeUserStorage).mockRejectedValueOnce(new StorageError("minio down"));

    const summary = await purgeExpiredAccounts();

    expect(summary).toEqual({ purged: 0, skipped: 1 });
    expect(await db.select().from(users).where(eq(users.id, user.id))).toHaveLength(1);
    const [req] = await db.select().from(gdprRequests).where(eq(gdprRequests.userId, user.id));
    expect(req.status).toBe("pending"); // rien n'a bouge, retente au prochain run
  });
});

describe("purgeExpiredAccounts : effacement complet", () => {
  // Casse : une table (presente ou future) garde une reference a l'utilisateur
  // purge (FK sans cascade qui bloque le DELETE, ou colonne sans FK oubliee).
  it("apres la purge, aucune colonne reliee a users.id ne reference encore le compte", async () => {
    const user = await createTestUser();
    const other = await createTestUser();
    await softDeleteAccount(user.id);
    await db.insert(sessions).values({
      userId: user.id,
      refreshTokenHash: `h-${user.id}`,
      familyId: crypto.randomUUID(),
      expiresAt: new Date(Date.now() + 86400000),
    });
    await db.insert(verificationTokens).values({
      userId: user.id,
      type: "password_reset",
      tokenHash: `v-${user.id}`,
      email: user.email,
      expiresAt: new Date(Date.now() + 86400000),
    });
    const [conv] = await db.insert(conversations).values({}).returning();
    await db.insert(conversationMembers).values([
      { conversationId: conv.id, userId: user.id },
      { conversationId: conv.id, userId: other.id },
    ]);
    const [msg] = await db
      .insert(messages)
      .values({ conversationId: conv.id, senderId: user.id, content: "salut" })
      .returning();
    const [custom] = await db
      .insert(games)
      .values({ title: "Mon jeu", slug: `mon-jeu-${user.id}`, isCustom: true, createdBy: user.id })
      .returning();
    const [shared] = await db
      .insert(games)
      .values({ title: "Catalogue", slug: `cat-${user.id}`, isCustom: false, createdBy: user.id })
      .returning();
    await expire(user.id);

    const summary = await purgeExpiredAccounts();
    expect(summary).toEqual({ purged: 1, skipped: 0 });

    // Toutes les colonnes qui ont une FK vers users(id), lues dans le catalogue :
    // une table ajoutee plus tard est controlee sans toucher a ce test.
    const refs = await db.execute<{ table_name: string; column_name: string }>(sql`
      select kcu.table_name, kcu.column_name
      from information_schema.table_constraints tc
      join information_schema.key_column_usage kcu
        on kcu.constraint_name = tc.constraint_name and kcu.table_schema = tc.table_schema
      join information_schema.constraint_column_usage ccu
        on ccu.constraint_name = tc.constraint_name and ccu.table_schema = tc.table_schema
      where tc.constraint_type = 'FOREIGN KEY' and tc.table_schema = 'public'
        and ccu.table_name = 'users' and ccu.column_name = 'id'`);
    const columns = [...refs];
    expect(columns.length).toBeGreaterThan(10);
    expect(columns.map((c) => c.table_name)).toContain("sessions");
    for (const { table_name, column_name } of columns) {
      const [row] = await db.execute<{ n: number }>(
        sql`select count(*)::int as n from ${sql.identifier(table_name)} where ${sql.identifier(column_name)} = ${user.id}`,
      );
      expect(row.n, `${table_name}.${column_name}`).toBe(0);
    }

    // Le message reste, anonymise (affiche "Utilisateur supprime" cote client).
    const [kept] = await db.select().from(messages).where(eq(messages.id, msg.id));
    expect(kept.senderId).toBeNull();
    expect(kept.content).toBe("salut");
    // Le jeu custom du compte disparait, le jeu du catalogue reste.
    expect(await db.select().from(games).where(eq(games.id, custom.id))).toHaveLength(0);
    expect(await db.select().from(games).where(eq(games.id, shared.id))).toHaveLength(1);
    // Les autres comptes ne sont pas touches.
    expect(await db.select().from(users).where(eq(users.id, other.id))).toHaveLength(1);
  });

  // Casse : pas d'email d'effacement, ou envoye avant le commit / pour un compte saute.
  it("envoie l'email account.deleted apres la purge, et aucun pour un compte saute", async () => {
    const purged = await createTestUser();
    const kept = await createTestUser();
    await softDeleteAccount(purged.id);
    await softDeleteAccount(kept.id);
    await drainBackgroundJobs();
    mail.clear(); // les emails de demande de suppression ne comptent pas ici
    await expire(purged.id);
    await expire(kept.id);
    vi.mocked(purgeUserStorage).mockImplementation(async (id: string) => {
      if (id === kept.id) throw new StorageError("minio down");
    });

    const summary = await purgeExpiredAccounts();
    await drainBackgroundJobs();

    expect(summary).toEqual({ purged: 1, skipped: 1 });
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].to).toBe(purged.email);
  });

  // Casse : le DELETE de users part avant la fin du storage, ou l'echec du
  // storage laisse la BDD a moitie purgee (gdpr completed, jeux supprimes).
  it("un echec du storage annule toute la purge du compte (gdpr, jeux custom, utilisateur)", async () => {
    const user = await createTestUser();
    await softDeleteAccount(user.id);
    const [custom] = await db
      .insert(games)
      .values({ title: "Mon jeu", slug: `rb-${user.id}`, isCustom: true, createdBy: user.id })
      .returning();
    await expire(user.id);
    vi.mocked(purgeUserStorage).mockRejectedValueOnce(new StorageError("minio down"));

    await purgeExpiredAccounts();

    expect(await db.select().from(games).where(eq(games.id, custom.id))).toHaveLength(1);
    const [req] = await db.select().from(gdprRequests).where(eq(gdprRequests.userId, user.id));
    expect(req.status).toBe("pending");
  });

  // Casse : le seuil de grace est evalue sans recontrole sous verrou, ou la purge ignore le calcul Postgres.
  it("ne purge pas un compte dont la grace court encore a la limite (J-29)", async () => {
    const user = await createTestUser();
    await db.update(users).set({ deletedAt: new Date(Date.now() - 29 * 86400000) }).where(eq(users.id, user.id));
    expect(await purgeExpiredAccounts()).toEqual({ purged: 0, skipped: 0 });
    expect(purgeUserStorage).not.toHaveBeenCalled();
  });
});

describe("restauration et purge concurrentes", () => {
  // Casse : la purge ne verrouille pas la ligne (ou ne recontrole pas le seuil) :
  // un compte restaure serait efface, ou un compte purge resurgirait.
  it("restauration pendant une purge en cours : 410, le compte est bien purge", async () => {
    const user = await createTestUser();
    const { deletedAt } = await softDeleteAccount(user.id);
    await expire(user.id);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let started!: () => void;
    const storageStarted = new Promise<void>((resolve) => (started = resolve));
    vi.mocked(purgeUserStorage).mockImplementationOnce(async () => {
      started();
      await gate;
    });

    const purge = purgeExpiredAccounts();
    await storageStarted; // la purge tient la ligne users (FOR UPDATE)
    const restoring = restoreAccount(user.id, deletedAt.getTime());
    release();

    expect(await restoring).toBe("gone");
    expect(await purge).toEqual({ purged: 1, skipped: 0 });
    expect(await db.select().from(users).where(eq(users.id, user.id))).toHaveLength(0);
  });

  // Casse : les deux operations reussissent (compte restaure ET efface) ou
  // aucune garde ne tranche. Autour de la limite de grace, un seul gagne.
  it("autour de la limite de grace, jamais de compte a la fois restaure et purge", async () => {
    process.env.ACCOUNT_PURGE_GRACE_DAYS = "0";
    for (let i = 0; i < 6; i++) {
      const user = await createTestUser();
      // La limite tombe dans ~40 ms : restauration et purge s'y croisent.
      await db.execute(sql`update users set deleted_at = now() + interval '40 milliseconds' where id = ${user.id}`);
      const [row] = await db.select().from(users).where(eq(users.id, user.id));
      await new Promise((resolve) => setTimeout(resolve, 30));
      // Une itération précédente peut laisser son compte en attente (restauration
      // refusée juste après la limite, purge passée juste avant) : la purge suivante
      // le ramasse aussi. La borne porte donc sur les candidats présents, pas sur 1.
      const pendingBefore = await db.select({ id: users.id }).from(users).where(isNotNull(users.deletedAt));

      const [restored, summary] = await Promise.all([
        restoreAccount(user.id, row.deletedAt!.getTime()),
        purgeExpiredAccounts(),
      ]);

      const remaining = await db.select().from(users).where(eq(users.id, user.id));
      if (restored === "restored") {
        expect(remaining).toHaveLength(1);
        expect(remaining[0].deletedAt).toBeNull();
      } else {
        expect(remaining.length === 0 || remaining[0].deletedAt !== null).toBe(true);
      }
      // purge = ligne disparue ; restauration = deleted_at null : jamais les deux.
      expect(restored === "restored" && remaining.length === 0).toBe(false);
      expect(summary.purged).toBeLessThanOrEqual(pendingBefore.length);
    }
  });
});
