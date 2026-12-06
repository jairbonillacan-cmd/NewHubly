import { resolveTurnstileSiteKey } from "../../../server/composition";
import { LoginScreen } from "../login/LoginScreen";

export const dynamic = "force-dynamic";

/** «Crear cuenta» con su propia URL limpia (#212), en lugar de /login?modo=registro. */
export default async function RegistroPage() {
  return <LoginScreen initialMode="signup" turnstileSiteKey={await resolveTurnstileSiteKey()} />;
}
