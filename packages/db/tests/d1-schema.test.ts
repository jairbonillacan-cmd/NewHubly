import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createRawD1Database, ensureD1ForeignKeys } from "../src/d1-client";
import * as dbPublicExports from "../src/index";
import { d1Schema, notes, todos, user, userPreferences, workspaceMembers, workspaces } from "../src/schema-d1";

type TestEnv = { DB: D1Database; TEST_MIGRATIONS: D1Migration[] };
const testEnv = env as unknown as TestEnv;
const EXPECTED_TABLES = [
  "account", "approval_decisions", "approval_link_pieces", "approval_links", "brand_media_assets", "brand_media_reservations", "brands", "chat_attachment_reservations",
  "chat_attachments", "chat_conversations", "chat_mentions", "chat_messages", "chat_quotas", "chat_reactions",
  "chat_reads", "chat_typing", "content_piece_comments", "content_piece_events", "content_piece_media",
  "content_pieces", "notes", "session", "todos", "user", "user_preferences", "user_presence", "verification",
  "workspace_invitations", "workspace_members", "workspaces",
] as const;

describe("Esquema y migraciones SQL de Cloudflare D1 (ADR 0015)", () => {
  beforeAll(async () => {
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
    await ensureD1ForeignKeys(testEnv.DB);
  });

  it("crea las 30 tablas, índices compuestos por workspace_id y mantiene d1-client fuera de exports", async () => {
    const tables = await testEnv.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations' ORDER BY name",
    ).all<{ name: string }>();
    expect(tables.results.map((r) => r.name)).toEqual([...EXPECTED_TABLES]);
    expect(Object.keys(d1Schema)).toHaveLength(30);

    const indexes = await testEnv.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    ).all<{ name: string }>();
    const indexNames = new Set(indexes.results.map((r) => r.name));
    for (const required of [
      "notes_workspace_created_archived_idx", "notes_workspace_visibility_archived_idx",
      "todos_workspace_created_done_due_idx", "todos_workspace_visibility_done_due_idx",
      "todos_workspace_brand_idx", "todos_workspace_piece_idx",
      "workspace_members_user_workspace_idx", "workspace_invitations_active_email_idx",
      "workspace_invitations_workspace_status_idx", "chat_messages_author_created_idx",
      "chat_messages_thread_idx", "chat_mentions_unread_idx", "chat_attachment_reservations_ws_msg_idx",
      "brands_workspace_visibility_archived_idx", "brands_workspace_created_idx",
      "content_pieces_workspace_planned_date_idx", "content_pieces_workspace_brand_idx",
      "content_pieces_workspace_visibility_archived_idx", "content_piece_events_workspace_piece_at_idx",
      "content_piece_comments_workspace_piece_created_idx",
      "brand_media_assets_workspace_brand_archived_idx", "brand_media_assets_workspace_visibility_archived_idx",
      "brand_media_assets_workspace_created_idx",
      "brand_media_reservations_workspace_expires_idx", "brand_media_reservations_workspace_author_expires_idx",
      "content_piece_media_workspace_asset_idx",
      "approval_links_workspace_live_idx", "approval_link_pieces_one_pending_idx",
      "approval_link_pieces_workspace_piece_idx", "approval_decisions_workspace_piece_created_idx",
    ]) {
      expect(indexNames.has(required), `Falta índice ${required}`).toBe(true);
    }

    expect("createRawD1Database" in dbPublicExports).toBe(false);
    expect("ensureD1ForeignKeys" in dbPublicExports).toBe(false);

    // Verifica que user.avatar_updated_at (0003) y user_preferences.onboarding_completed_at (0008) existen, y el CHECK de wallpaper coincide con D1.
    const userCols = await testEnv.DB.prepare("PRAGMA table_info(user)").all<{ name: string }>();
    expect(userCols.results.map((c) => c.name)).toContain("avatar_updated_at");

    const prefCols = await testEnv.DB.prepare("PRAGMA table_info(user_preferences)").all<{ name: string }>();
    expect(prefCols.results.map((c) => c.name)).toContain("onboarding_completed_at");

    const prefTable = await testEnv.DB.prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'user_preferences'",
    ).first<{ sql: string }>();
    const list = /check\s*\(\s*wallpaper\s+in\s*\(([\s\S]*?)\)\s*\)/i.exec(prefTable?.sql ?? "")?.[1] ?? "";
    const sqlWallpapers = [...list.matchAll(/'([^']+)'/g)].map((m) => m[1]!).sort();
    expect([...userPreferences.wallpaper.enumValues].sort()).toEqual(sqlWallpapers);
  });

  it("aplica PRAGMA foreign_keys = ON, impide enlaces cross-tenant y desvincula todos al borrar una nota", async () => {
    const db = createRawD1Database(testEnv.DB);
    const now = new Date();
    const iso = now.toISOString();
    const u1 = "11111111-1111-4111-8111-111111111111";
    const wsA = "22222222-2222-4222-8222-222222222221";
    const wsB = "22222222-2222-4222-8222-222222222222";
    const noteA = "33333333-3333-4333-8333-333333333331";
    const todoA = "44444444-4444-4444-8444-444444444441";

    await db.insert(user).values({ id: u1, name: "Ana", email: "ana@hubly.mx", emailVerified: true, createdAt: now, updatedAt: now });
    await db.insert(workspaces).values([
      { id: wsA, name: "Espacio A", slug: "ws-a", kind: "agency", createdAt: iso, updatedAt: iso },
      { id: wsB, name: "Espacio B", slug: "ws-b", kind: "agency", createdAt: iso, updatedAt: iso },
    ]);
    await db.insert(workspaceMembers).values([
      { workspaceId: wsA, userId: u1, role: "owner", createdAt: iso },
      { workspaceId: wsB, userId: u1, role: "owner", createdAt: iso },
    ]);
    await db.insert(notes).values({ id: noteA, workspaceId: wsA, createdBy: u1, title: "Nota A", content: "Hola", createdAt: iso, updatedAt: iso });

    await expect(
      db.insert(todos).values({ id: "44444444-4444-4444-8444-444444444449", workspaceId: wsB, createdBy: u1, noteId: noteA, title: "Cross", createdAt: iso, updatedAt: iso }),
    ).rejects.toThrow();

    await db.insert(todos).values({ id: todoA, workspaceId: wsA, createdBy: u1, noteId: noteA, title: "Mismo ws", createdAt: iso, updatedAt: iso });
    await db.delete(notes).where(eq(notes.id, noteA));
    const [remaining] = await db.select().from(todos).where(eq(todos.id, todoA));
    expect(remaining?.workspaceId).toBe(wsA);
    expect(remaining?.noteId).toBeNull();
  });

  it("refuerza CHECKs de cuarentena R2 (prefijo raíz quarantine/), directos canónicos, emoji y longitud de nota", async () => {
    const ws = "22222222-2222-4222-8222-222222222221";
    const u1 = "11111111-1111-4111-8111-111111111111";
    const u2 = "11111111-1111-4111-8111-111111111112";
    const conv = "55555555-5555-4555-8555-555555555551";
    const msg = "66666666-6666-4666-8666-666666666661";
    const att = "77777777-7777-4777-8777-777777777771";

    await testEnv.DB.prepare("INSERT INTO user (id, name, email) VALUES (?, 'Luis', 'luis@hubly.mx')").bind(u2).run();
    // Directo con member_low >= member_high debe fallar CHECK
    await expect(
      testEnv.DB.prepare("INSERT INTO chat_conversations (workspace_id, id, kind, member_low, member_high) VALUES (?, ?, 'direct', ?, ?)").bind(ws, conv, u2, u1).run(),
    ).rejects.toThrow();

    await testEnv.DB.prepare("INSERT INTO chat_conversations (workspace_id, id, kind, slug) VALUES (?, ?, 'channel', 'general')").bind(ws, conv).run();
    await testEnv.DB.prepare(
      "INSERT INTO chat_messages (workspace_id, conversation_id, id, author_id, retry_key, message_number, change_number, body) VALUES (?, ?, ?, ?, ?, 1, 1, 'hola')",
    ).bind(ws, conv, msg, u1, "88888888-8888-4888-8888-888888888881").run();

    // Ruta antigua sin prefijo raíz `quarantine/` debe ser rechazada
    await expect(
      testEnv.DB.prepare(
        "INSERT INTO chat_attachment_reservations (id, workspace_id, conversation_id, message_id, author_id, file_name, mime_type, byte_size, quarantine_path, final_path, expires_at) VALUES (?, ?, ?, ?, ?, 'a.png', 'image/png', 100, ?, ?, '2099-01-01T00:00:00.000Z')",
      ).bind(att, ws, conv, msg, u1, `${ws}/${conv}/quarantine/${att}`, `${ws}/${conv}/${att}`).run(),
    ).rejects.toThrow();

    // Ruta con prefijo raíz `quarantine/{ws}/{conv}/{id}` debe aceptarse
    const ok = await testEnv.DB.prepare(
      "INSERT INTO chat_attachment_reservations (id, workspace_id, conversation_id, message_id, author_id, file_name, mime_type, byte_size, quarantine_path, final_path, expires_at) VALUES (?, ?, ?, ?, ?, 'a.png', 'image/png', 100, ?, ?, '2099-01-01T00:00:00.000Z')",
    ).bind(att, ws, conv, msg, u1, `quarantine/${ws}/${conv}/${att}`, `${ws}/${conv}/${att}`).run();
    expect(ok.success).toBe(true);

    // Emojis pictográficos válidos (incluidos tonos de piel, banderas, ZWJ y símbolos >= U+203C) pasan CHECK
    for (const validEmoji of ["👍🏽", "❤️", "👩‍💻", "🇲🇽", "‼️"]) {
      const res = await testEnv.DB.prepare(
        "INSERT INTO chat_reactions (workspace_id, conversation_id, message_id, user_id, emoji) VALUES (?, ?, ?, ?, ?)",
      ).bind(ws, conv, msg, u1, validEmoji).run();
      expect(res.success).toBe(true);
    }

    // Texto no pictográfico, emoji > 16 bytes UTF-8, mensaje solo saltos de línea, archivar #general y nota > 100000 chars fallan CHECK
    for (const badEmoji of ["abc", " ", "👍a", "<script>", "😀😀😀😀😀"]) {
      await expect(
        testEnv.DB.prepare("INSERT INTO chat_reactions (workspace_id, conversation_id, message_id, user_id, emoji) VALUES (?, ?, ?, ?, ?)").bind(ws, conv, msg, u1, badEmoji).run(),
      ).rejects.toThrow();
    }
    await expect(
      testEnv.DB.prepare("INSERT INTO chat_messages (workspace_id, conversation_id, id, author_id, retry_key, message_number, change_number, body) VALUES (?, ?, ?, ?, ?, 2, 2, ?)").bind(ws, conv, "66666666-6666-4666-8666-666666666662", u1, "88888888-8888-4888-8888-888888888882", " \t\n\r ").run(),
    ).rejects.toThrow();
    await expect(
      testEnv.DB.prepare("UPDATE chat_conversations SET archived_at = '2026-12-05T00:00:00.000Z' WHERE workspace_id = ? AND id = ?").bind(ws, conv).run(),
    ).rejects.toThrow();
    await expect(
      testEnv.DB.prepare("INSERT INTO notes (id, workspace_id, created_by, content) VALUES (?, ?, ?, ?)").bind("33333333-3333-4333-8333-333333333339", ws, u1, "x".repeat(100001)).run(),
    ).rejects.toThrow();

    // Cascada limpia al borrar un workspace completo
    await testEnv.DB.prepare("DELETE FROM workspaces WHERE id = ?").bind(ws).run();
    const leftover = await testEnv.DB.prepare("SELECT count(*) AS n FROM chat_conversations WHERE workspace_id = ?").bind(ws).first<{ n: number }>();
    expect(leftover?.n).toBe(0);
  });
});
