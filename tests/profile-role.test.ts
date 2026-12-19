import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { GET as profileGet, PUT as profilePut } from "../app/api/profile/route.ts";
import { parseRole, roleForSelfServiceUpdate } from "../lib/profile.ts";
import {
  createSessionToken,
  SESSION_COOKIE,
  type SessionUser,
} from "../lib/session.ts";

const viajero: SessionUser = {
  id: "viajero-user",
  email: "viajero@mapucoin.test",
  name: "Viajero Uno",
  emailVerified: true,
};

function cookieJar(res: Response, previous = "") {
  const jar = new Map<string, string>();
  for (const part of previous.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    const name = eq === -1 ? trimmed : trimmed.slice(0, eq);
    const value = eq === -1 ? "" : trimmed.slice(eq + 1);
    jar.set(name, value);
  }
  for (const line of res.headers.getSetCookie()) {
    const pair = line.split(";")[0];
    const eq = pair.indexOf("=");
    const name = eq === -1 ? pair : pair.slice(0, eq);
    const value = eq === -1 ? "" : pair.slice(eq + 1);
    if (/Max-Age=0/i.test(line)) jar.delete(name);
    else jar.set(name, value);
  }
  return [...jar.entries()].map(([name, value]) => `${name}=${value}`).join("; ");
}

async function sessionCookie(user: SessionUser) {
  return `${SESSION_COOKIE}=${await createSessionToken(user)}`;
}

async function putProfile(cookie: string, body: Record<string, unknown>) {
  const res = await profilePut(
    new Request("http://localhost/api/profile", {
      method: "PUT",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  const data = (await res.json()) as {
    error?: string;
    profile?: { role?: string; fullName?: string; phone?: string; city?: string };
  };
  return { res, data, cookie: cookieJar(res, cookie) };
}

async function getProfile(cookie: string) {
  const res = await profileGet(
    new Request("http://localhost/api/profile", {
      headers: { cookie },
    }),
  );
  const data = (await res.json()) as {
    profile?: { role?: string; fullName?: string; phone?: string; city?: string };
  };
  return { res, data };
}

describe("profile role self-escalation (CP-28)", () => {
  it("keeps a viajero on traveler when PUT /api/profile asks for partner or admin", async () => {
    const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const prevKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    try {
      let cookie = await sessionCookie(viajero);
      const named = await putProfile(cookie, {
        fullName: "Viajero Uno",
        email: viajero.email,
        phone: "+56911111111",
        city: "Pucón",
        instagram: "@viajero",
        role: "traveler",
      });
      assert.equal(named.res.status, 200);
      assert.equal(named.data.profile?.role, "traveler");
      assert.equal(named.data.profile?.fullName, "Viajero Uno");
      cookie = named.cookie;

      for (const role of ["partner", "owner", "admin", "captain", "Partner"]) {
        const escalated = await putProfile(cookie, {
          fullName: "Viajero Uno",
          email: viajero.email,
          phone: "+56911111111",
          city: "Pucón",
          instagram: "@viajero",
          role,
        });
        assert.equal(escalated.res.status, 200, role);
        assert.equal(escalated.data.profile?.role, "traveler", role);
        cookie = escalated.cookie;
      }

      const loaded = await getProfile(cookie);
      assert.equal(loaded.res.status, 200);
      assert.equal(loaded.data.profile?.role, "traveler");
    } finally {
      if (prevUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
      else process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
      if (prevKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      else process.env.SUPABASE_SERVICE_ROLE_KEY = prevKey;
    }
  });

  it("still saves ordinary profile fields for a viajero", async () => {
    const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const prevKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    try {
      const cookie = await sessionCookie({
        ...viajero,
        id: "viajero-edit",
        email: "edit@mapucoin.test",
      });
      const saved = await putProfile(cookie, {
        fullName: "Ana Viajera",
        email: "edit@mapucoin.test",
        phone: "+56922222222",
        city: "Pucón",
        instagram: "mapucoin",
        role: "partner",
      });
      assert.equal(saved.res.status, 200);
      assert.equal(saved.data.profile?.fullName, "Ana Viajera");
      assert.equal(saved.data.profile?.phone, "+56922222222");
      assert.equal(saved.data.profile?.city, "Pucón");
      assert.equal(saved.data.profile?.role, "traveler");

      const loaded = await getProfile(saved.cookie);
      assert.equal(loaded.data.profile?.fullName, "Ana Viajera");
      assert.equal(loaded.data.profile?.phone, "+56922222222");
      assert.equal(loaded.data.profile?.city, "Pucón");
      assert.equal(loaded.data.profile?.role, "traveler");
    } finally {
      if (prevUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
      else process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
      if (prevKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      else process.env.SUPABASE_SERVICE_ROLE_KEY = prevKey;
    }
  });

  it("does not treat partner or admin as a self-service role", () => {
    assert.equal(parseRole("partner"), "partner");
    assert.equal(parseRole("admin"), "traveler");
    assert.equal(roleForSelfServiceUpdate("traveler"), "traveler");
    assert.equal(roleForSelfServiceUpdate("partner"), "partner");
  });

  it("shows role as read-only on /app/cuenta and ignores body.role on PUT", () => {
    const ui = readFileSync("components/app/AccountTab.tsx", "utf8");
    assert.match(ui, /a\.account\.roles\[profile\?\.role \|\| "traveler"\]/);
    assert.doesNotMatch(ui, /setRole\(/);
    assert.doesNotMatch(ui, /PROFILE_ROLES\.map/);
    assert.doesNotMatch(ui, /onClick=\{\(\) => setRole/);

    const route = readFileSync("app/api/profile/route.ts", "utf8");
    assert.match(route, /roleForSelfServiceUpdate\(current\.role\)/);
    assert.doesNotMatch(route, /parseRole\(body\.role/);
    assert.doesNotMatch(route, /role: dbRole\(role\)/);

    const sql = readFileSync("supabase/profile-role-lock.sql", "utf8");
    const rollback = readFileSync("supabase/rollback/profile-role-lock.sql", "utf8");
    assert.match(sql, /mapucoin_guard_profile_role/);
    assert.match(sql, /profiles\.role cannot be changed/);
    assert.match(sql, /service_role/);
    assert.match(rollback, /drop trigger if exists mapucoin_guard_profile_role/);
    assert.doesNotMatch(rollback, /drop table[^;]*\bprofiles\b/i);
  });
});
