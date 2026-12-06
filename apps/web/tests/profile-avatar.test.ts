import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { GET as getAvatarRoute } from "../src/app/api/media/avatars/[userId]/route";
import {
  avatarObjectPath,
  createInMemoryStorageAdapterForTests,
  setD1DatabaseForTests,
  setSessionResolverForTests,
  setStoragePortForTests,
  uploadUserAvatar,
} from "../src/server/composition";
import { signCoworkerAvatar, signCoworkerAvatars } from "../src/server/composition/profile";
import { createTestD1Database, seedTestUser, type TestD1Handle } from "./helpers/test-d1";

const anaId = "11111111-1111-4111-8111-111111111111";
const betoId = "22222222-2222-4222-8222-222222222222";
const carlaId = "33333333-3333-4333-8333-333333333333";
const agencyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const otherAgencyId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const makePng = () => {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0;
  });
  const crc32 = (buf: Uint8Array) => {
    let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length), view = new DataView(out.buffer);
    view.setUint32(0, data.length);
    for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8); view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
    return out;
  };
  const ihdr = new Uint8Array(13), v = new DataView(ihdr.buffer);
  v.setUint32(0, 4); v.setUint32(4, 4); ihdr[8] = 8; ihdr[9] = 2;
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", new Uint8Array([0x78, 0x9c, 0x63, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01])),
    chunk("IEND", new Uint8Array(0)),
  ];
  const total = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let off = 0; for (const p of parts) { total.set(p, off); off += p.length; }
  return total;
};

describe("Avatares privados en R2, autorización por agencia en D1 y ruta /api/media/avatars/[userId] (issue 330)", () => {
  let d1: TestD1Handle;
  let storage: ReturnType<typeof createInMemoryStorageAdapterForTests>;

  const actAs = (userId: string | null) =>
    setSessionResolverForTests(userId ? () => ({ claims: { sub: userId, role: "authenticated" }, email: "user@hubly.mx", displayName: null }) : () => null);

  beforeEach(() => {
    d1 = createTestD1Database();
    storage = createInMemoryStorageAdapterForTests();
    setD1DatabaseForTests(d1.binding);
    setStoragePortForTests(storage);

    seedTestUser(d1, { id: anaId, email: "ana@hubly.mx" });
    seedTestUser(d1, { id: betoId, email: "beto@hubly.mx" });
    seedTestUser(d1, { id: carlaId, email: "carla@hubly.mx" });

    const ts = new Date().toISOString();
    d1.sqlite.prepare("INSERT INTO workspaces (id, name, slug, kind, created_at, updated_at) VALUES (?, 'Agencia Uno', 'ag-uno', 'agency', ?, ?)").run(agencyId, ts, ts);
    d1.sqlite.prepare("INSERT INTO workspaces (id, name, slug, kind, created_at, updated_at) VALUES (?, 'Agencia Dos', 'ag-dos', 'agency', ?, ?)").run(otherAgencyId, ts, ts);
    d1.sqlite.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)").run(agencyId, anaId, ts);
    d1.sqlite.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'editor', ?)").run(agencyId, betoId, ts);
    d1.sqlite.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)").run(otherAgencyId, carlaId, ts);
  });

  afterEach(() => {
    setSessionResolverForTests(null);
    setStoragePortForTests(null);
    setD1DatabaseForTests(null);
    d1.close();
  });

  it("resuelve URLs privadas para compañeros de agencia, oculta externos/sin foto y no toca D1 ni Storage si nadie tiene foto", async () => {
    await uploadUserAvatar(anaId, makePng());
    await uploadUserAvatar(carlaId, makePng());

    actAs(betoId);
    const anaUrl = await signCoworkerAvatar(anaId);
    expect(anaUrl).toMatch(new RegExp(`^/api/media/avatars/${anaId}\\?v=`));
    // Carla es de otra agencia: jamás se expone su avatar.
    expect(await signCoworkerAvatar(carlaId)).toBeNull();
    // IDs inválidos rechazados.
    expect(await signCoworkerAvatar("../otra-ruta")).toBeNull();
    expect(await signCoworkerAvatar("")).toBeNull();

    const batch = await signCoworkerAvatars([
      { id: anaId, hasAvatar: true },
      { id: anaId, hasAvatar: true },
      { id: betoId, hasAvatar: false },
      { id: carlaId, hasAvatar: true },
      { id: "no-es-uuid", hasAvatar: true },
    ]);
    expect(batch.get(anaId)).toBe(anaUrl);
    expect(batch.get(betoId)).toBeNull();
    expect(batch.get(carlaId)).toBeNull();
    expect(batch.get("no-es-uuid")).toBeNull();

    // Si nadie tiene foto, no consulta D1 ni Storage.
    const headSpy = vi.spyOn(storage, "head");
    const prepareSpy = vi.spyOn(d1.binding, "prepare");
    const emptyBatch = await signCoworkerAvatars([{ id: anaId, hasAvatar: false }]);
    expect(emptyBatch.get(anaId)).toBeNull();
    expect(headSpy).not.toHaveBeenCalled();
    expect(prepareSpy).not.toHaveBeenCalled();
  });

  it("GET /api/media/avatars/[userId] exige sesión (401), autoriza dueño y compañeros de agencia (200 con cabeceras seguras) y oculta ajenos o MIME peligrosos (404)", async () => {
    await uploadUserAvatar(anaId, makePng());
    const callRoute = (userId: string) =>
      getAvatarRoute(new Request(`http://localhost:3100/api/media/avatars/${userId}`), { params: Promise.resolve({ userId }) });

    // 1. Sin sesión → 401
    actAs(null);
    const unauth = await callRoute(anaId);
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("x-content-type-options")).toBe("nosniff");
    expect(unauth.headers.get("cache-control")).toBe("private, no-store");

    // 2. Compañero de la misma agencia (Beto) → 200 con cabeceras seguras
    actAs(betoId);
    const coworkerRes = await callRoute(anaId);
    expect(coworkerRes.status).toBe(200);
    expect(coworkerRes.headers.get("content-type")).toBe("image/png");
    expect(coworkerRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(coworkerRes.headers.get("cache-control")).toBe("private, max-age=300");
    expect(coworkerRes.headers.get("content-disposition")).toBe("inline");
    expect(coworkerRes.headers.get("content-security-policy")).toBe("sandbox");
    expect((await coworkerRes.arrayBuffer()).byteLength).toBeGreaterThan(0);

    // 3. Dueña (Ana) → 200
    actAs(anaId);
    expect((await callRoute(anaId)).status).toBe(200);

    // 4. Externa de otra agencia (Carla) → 404 sin oráculo
    actAs(carlaId);
    expect((await callRoute(anaId)).status).toBe(404);

    // 5. UUID inválido o avatar inexistente → 404
    actAs(betoId);
    expect((await callRoute("no-uuid")).status).toBe(404);
    expect((await callRoute(betoId)).status).toBe(404);

    // 6. Tras expulsar a Beto de la agencia → pierde acceso inmediatamente (404)
    d1.sqlite.prepare("DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?").run(agencyId, betoId);
    expect((await callRoute(anaId)).status).toBe(404);

    // 7. Defensa en profundidad: si un objeto en R2 trae HTML/SVG en vez de imagen válida, se rechaza con 404.
    await storage.put(avatarObjectPath(anaId), new TextEncoder().encode("<svg onload=alert(1)></svg>"), { contentType: "image/svg+xml" });
    actAs(anaId);
    expect((await callRoute(anaId)).status).toBe(404);
  });
});
