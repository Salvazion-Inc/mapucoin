import { NextResponse } from "next/server";
import {
  emptyProfile,
  parseInstagram,
  parseRole,
  PROFILE_COOKIE,
  profileCookie,
  publicProfile,
  readProfileMap,
  roleForSelfServiceUpdate,
  sanitizeProfile,
  signProfileMap,
} from "@/lib/profile";
import {
  ACCOUNTS_COOKIE,
  accountsCookie,
  authSecretFailureResponse,
  cookieValue,
  createSessionToken,
  readAccounts,
  sessionCookie,
  signAccounts,
} from "@/lib/session";
import { getSupabase } from "@/lib/supabase";
import { requireVerifiedAccount } from "@/lib/verified-access";

export const runtime = "nodejs";

async function loadProfile(req: Request, userId: string, fallbackEmail: string) {
  const map = await readProfileMap(
    cookieValue(req.headers.get("cookie"), PROFILE_COOKIE),
  );
  const local = map[userId];
  const supabase = getSupabase();
  if (supabase) {
    try {
      const { data } = await supabase
        .from("profiles")
        .select("full_name, phone, role")
        .eq("id", userId)
        .maybeSingle();
      if (data) {
        const fromDb = sanitizeProfile(
          {
            fullName: data.full_name || "",
            email: fallbackEmail,
            phone: data.phone || "",
            role: parseRole(data.role),
            instagram: local?.instagram || "",
            city: local?.city || "",
            cityLat: local?.cityLat ?? null,
            cityLng: local?.cityLng ?? null,
          },
          emptyProfile({
            id: userId,
            email: fallbackEmail,
            name: "",
            emailVerified: false,
          }),
        );
        if (!local) return fromDb;
        // Cookie may hold name/phone/city; role always comes from the database.
        return { ...sanitizeProfile(local, fromDb), role: fromDb.role };
      }
    } catch {
      /* cookie profile still works */
    }
  }
  return local ?? null;
}

export async function GET(req: Request) {
  const gate = await requireVerifiedAccount(req);
  if (!gate.ok) return gate.response;
  const user = gate.user;
  const stored = await loadProfile(req, user.id, user.email);
  const profile = sanitizeProfile(stored, emptyProfile(user));
  return NextResponse.json({ profile: publicProfile(profile) });
}

export async function PUT(req: Request) {
  const blocked = authSecretFailureResponse();
  if (blocked) return blocked;

  const gate = await requireVerifiedAccount(req);
  if (!gate.ok) return gate.response;
  const user = gate.user;

  const body = await req.json().catch(() => ({}));
  const current = sanitizeProfile(
    await loadProfile(req, user.id, user.email),
    emptyProfile(user),
  );

  const fullName = String(body.fullName || "").trim();
  const email = String(body.email || "").trim().toLowerCase();
  const phone = String(body.phone || "").trim();
  if (!fullName || fullName.length < 2) {
    return NextResponse.json({ error: "name" }, { status: 400 });
  }
  if (!email || !email.includes("@")) {
    return NextResponse.json({ error: "email" }, { status: 400 });
  }

  // Ignore body.role (partner/owner/admin/…). Users cannot self-assign a role.
  const role = roleForSelfServiceUpdate(current.role);
  const instagram = parseInstagram(String(body.instagram ?? current.instagram));
  if (instagram === "invalid") {
    return NextResponse.json({ error: "instagram" }, { status: 400 });
  }
  const city = String(body.city || "").trim().slice(0, 80);
  const cityLat = numOrNull(body.cityLat);
  const cityLng = numOrNull(body.cityLng);

  const profile = {
    fullName,
    email,
    phone,
    role,
    instagram,
    city,
    cityLat,
    cityLng,
  };

  const map = await readProfileMap(
    cookieValue(req.headers.get("cookie"), PROFILE_COOKIE),
  );
  map[user.id] = profile;
  const ids = Object.keys(map);
  if (ids.length > 25) {
    for (const id of ids.slice(0, ids.length - 25)) delete map[id];
  }

  const supabase = getSupabase();
  if (supabase) {
    try {
      // Never write role from this user-facing endpoint. Privileged grants stay
      // on service-role/admin paths; omitting role leaves an existing owner row.
      const { data: existing } = await supabase
        .from("profiles")
        .select("id")
        .eq("id", user.id)
        .maybeSingle();
      if (existing) {
        await supabase
          .from("profiles")
          .update({
            full_name: fullName,
            phone,
          })
          .eq("id", user.id);
      } else {
        await supabase.from("profiles").insert({
          id: user.id,
          full_name: fullName,
          phone,
          role: "traveler",
        });
      }
    } catch {
      /* cookie is enough */
    }
  }

  const users = await readAccounts(
    cookieValue(req.headers.get("cookie"), ACCOUNTS_COOKIE),
  );
  const account = users.find((u) => u.id === user.id);
  if (account) account.name = fullName;

  const session = await createSessionToken({
    id: user.id,
    email: user.email,
    name: fullName,
    emailVerified: user.emailVerified,
    legacyVerification: user.legacyVerification === true,
    sessionVersion: user.sessionVersion,
  });
  const vault = await signProfileMap(map);
  const res = NextResponse.json({ profile: publicProfile(profile) });
  res.headers.append("Set-Cookie", sessionCookie(session));
  res.headers.append("Set-Cookie", profileCookie(vault));
  if (account) {
    res.headers.append("Set-Cookie", accountsCookie(await signAccounts(users)));
  }
  return res;
}

function numOrNull(value: unknown) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
