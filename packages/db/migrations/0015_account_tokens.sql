ALTER TABLE "verification_tokens" ADD COLUMN "email" varchar(255) NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_verification_tokens_active" ON "verification_tokens" USING btree ("user_id","type") WHERE "verification_tokens"."used_at" is null;--> statement-breakpoint
-- Correction de donnees : les comptes crees par Microsoft avaient email_verified = true
-- en dur, or Microsoft n'atteste pas l'adresse en multi-tenant. Ils repassent en non
-- verifie et valideront leur adresse par lien.
UPDATE "users" SET "email_verified" = false, "email_verified_at" = NULL
WHERE "id" IN (SELECT "user_id" FROM "auth_providers" WHERE "provider" = 'microsoft');
