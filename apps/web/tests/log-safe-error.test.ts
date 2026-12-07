import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { logSafeError } from "../src/server/composition/invitations";

describe("logSafeError (NV-12, regla 6 de fronteras)", () => {
  it("deja solo name y code: nunca message, stack ni cause", () => {
    const err = Object.assign(new Error("D1_ERROR: invitado@empresa.com token=abc123"), {
      code: "SQLITE_CONSTRAINT",
      cause: new Error("detalle con datos personales"),
    });
    const safe = logSafeError(err);

    expect(safe).toEqual({ name: "Error", code: "SQLITE_CONSTRAINT" });
    expect(JSON.stringify(safe)).not.toMatch(/empresa\.com|abc123|datos personales/);
  });

  it("tolera valores que no son errores sin lanzar ni copiar su contenido", () => {
    expect(logSafeError(null)).toEqual({});
    expect(logSafeError("correo@empresa.com")).toEqual({});
    expect(logSafeError({ name: { toString: () => "x" }, code: 23505 })).toEqual({ code: 23505 });
  });
});
