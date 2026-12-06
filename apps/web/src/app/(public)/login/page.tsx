import { resolveTurnstileSiteKey } from "../../../server/composition";
import { LoginScreen } from "./LoginScreen";

export const dynamic = "force-dynamic";

export default async function LoginPage() {
  return <LoginScreen turnstileSiteKey={await resolveTurnstileSiteKey()} />;
}
