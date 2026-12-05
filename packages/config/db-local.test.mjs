import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { describe, expect, it } from "vitest";
import { CI_WORKFLOW, listMigrations, parseCiDatabase } from "./db-local.mjs";

describe("Postgres local igual al de CI (issue 308)", () => {
  it("lee del workflow real la imagen y los dos bloques de arranque, sin la sangría del YAML", () => {
    const { image, bootstraps } = parseCiDatabase(readFileSync(CI_WORKFLOW, "utf8"));
    expect(image).toMatch(/^public\.ecr\.aws\/supabase\/postgres:17\./);
    expect(bootstraps.map(({ name }) => name)).toEqual(["Bootstrap Supabase roles y auth", "Bootstrap Supabase storage"]);
    for (const { user, sql } of bootstraps) {
      expect(user).toBe("supabase_admin");
      expect(sql).not.toMatch(/^ {10}/m);
      expect(sql).not.toContain("EOF");
    }
    expect(bootstraps[0]?.sql).toContain("CREATE ROLE authenticated");
    expect(bootstraps[0]?.sql).toContain("CREATE TABLE IF NOT EXISTS auth.users");
    expect(bootstraps[1]?.sql).toContain("CREATE TABLE IF NOT EXISTS storage.objects");
  });

  it("aplica las migraciones en orden de nombre, como `ls | sort` en CI", () => {
    const names = listMigrations().map((file) => basename(file));
    expect(names.length).toBeGreaterThan(0);
    expect(names).toEqual([...names].sort());
    expect(names.every((name) => name.endsWith(".sql"))).toBe(true);
  });

  it("falla con un mensaje claro si el workflow cambia de forma", () => {
    expect(() => parseCiDatabase("jobs: {}\n")).toThrow(/imagen del servicio postgres/);
    expect(() => parseCiDatabase("services:\n  postgres:\n    image: x:1\n")).toThrow(/Bootstrap/);
  });
});
