import { describe, expect, it } from "vitest";
import Fastify from "fastify";
import { parseTrustProxy } from "../trust-proxy.js";

async function ipSeenBehind(trustProxyEnv: string | undefined) {
  const app = Fastify({ trustProxy: parseTrustProxy(trustProxyEnv) });
  app.get("/ip", async (req) => ({ ip: req.ip }));
  const res = await app.inject({
    method: "GET",
    url: "/ip",
    remoteAddress: "10.0.0.9",
    headers: { "x-forwarded-for": "203.0.113.7" },
  });
  return res.json().ip as string;
}

describe("TRUST_PROXY", () => {
  // Casse attrapee : trustProxy a true par defaut, un client forge son IP et contourne la limitation de debit.
  it.each([undefined, "", "  ", "0"])("%j : un X-Forwarded-For forge est ignore", async (value) => {
    expect(await ipSeenBehind(value)).toBe("10.0.0.9");
  });

  it("avec un saut, l'IP client vient de X-Forwarded-For", async () => {
    expect(await ipSeenBehind("1")).toBe("203.0.113.7");
  });

  it.each(["abc", "-1", "1.5"])("refuse la valeur invalide %j", (value) => {
    expect(() => parseTrustProxy(value)).toThrow(/TRUST_PROXY/);
  });
});
