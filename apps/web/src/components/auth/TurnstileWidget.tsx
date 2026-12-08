"use client";
import React, { useEffect, useRef } from "react";

export type TurnstileWidgetAction = "login" | "signup" | "invitation" | "approval_decision";

export interface TurnstileWidgetProps {
  siteKey: string | null;
  action: TurnstileWidgetAction;
  onToken: (token: string) => void;
  resetKey?: number;
}

interface TurnstileRenderOptions {
  sitekey: string;
  action: TurnstileWidgetAction;
  theme?: "light" | "dark" | "auto";
  callback?: (token: string) => void;
  "expired-callback"?: () => void;
  "error-callback"?: () => void;
}

interface TurnstileApi {
  render: (container: HTMLElement, options: TurnstileRenderOptions) => string;
  reset: (widgetId?: string) => void;
  remove: (widgetId?: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

export const TURNSTILE_SCRIPT_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
const SCRIPT_SELECTOR = 'script[data-hubly-turnstile="true"], script[src^="https://challenges.cloudflare.com/turnstile/v0/api.js"]';
const CONTROL_RE = /[\u0000-\u001F\u007F-\u009F]/;
const VISIBLE_ASCII_RE = /^[\u0021-\u007E]+$/;
const MAX_SITE_KEY_LENGTH = 128;

function normalizeTurnstileSiteKey(raw: string | null): string | null {
  if (typeof raw !== "string" || CONTROL_RE.test(raw)) {
    return null;
  }
  const trimmed = raw.trim();
  if (
    trimmed.length === 0
    || trimmed.length > MAX_SITE_KEY_LENGTH
    || !VISIBLE_ASCII_RE.test(trimmed)
  ) {
    return null;
  }
  return trimmed;
}

export function TurnstileWidget({ siteKey, action, onToken, resetKey }: TurnstileWidgetProps) {
  const normalizedSiteKey = normalizeTurnstileSiteKey(siteKey);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);
  const onTokenRef = useRef(onToken);
  const lastResetKeyRef = useRef(resetKey);

  useEffect(() => {
    onTokenRef.current = onToken;
  }, [onToken]);

  useEffect(() => {
    if (!normalizedSiteKey || typeof window === "undefined" || typeof document === "undefined") {
      return;
    }

    let cancelled = false;
    let scriptEl: HTMLScriptElement | null = null;

    const mountWidget = () => {
      if (cancelled || !containerRef.current || widgetIdRef.current !== null || !window.turnstile?.render) {
        return;
      }
      try {
        widgetIdRef.current = window.turnstile.render(containerRef.current, {
          sitekey: normalizedSiteKey,
          action,
          theme: "auto",
          callback: (token: string) => {
            onTokenRef.current(token);
          },
          "expired-callback": () => {
            onTokenRef.current("");
          },
          "error-callback": () => {
            onTokenRef.current("");
          },
        });
      } catch {
        onTokenRef.current("");
      }
    };

    const handleLoad = () => {
      mountWidget();
    };
    const handleError = () => {
      if (scriptEl?.dataset.hublyTurnstile === "true") {
        scriptEl.removeEventListener("load", handleLoad);
        scriptEl.removeEventListener("error", handleError);
        scriptEl.remove();
        scriptEl = null;
      }
      if (!cancelled) onTokenRef.current("");
    };

    if (window.turnstile?.render) {
      mountWidget();
    } else {
      const existing = document.querySelector<HTMLScriptElement>(SCRIPT_SELECTOR);
      if (existing) {
        scriptEl = existing;
        existing.addEventListener("load", handleLoad);
        existing.addEventListener("error", handleError);
      } else {
        const script = document.createElement("script");
        script.src = TURNSTILE_SCRIPT_SRC;
        script.async = true;
        script.defer = true;
        script.dataset.hublyTurnstile = "true";
        script.addEventListener("load", handleLoad);
        script.addEventListener("error", handleError);
        document.head.appendChild(script);
        scriptEl = script;
      }
    }

    return () => {
      cancelled = true;
      scriptEl?.removeEventListener("load", handleLoad);
      scriptEl?.removeEventListener("error", handleError);
      const currentId = widgetIdRef.current;
      widgetIdRef.current = null;
      if (currentId !== null && window.turnstile?.remove) {
        try {
          window.turnstile.remove(currentId);
        } catch {
          // El contenedor ya pudo desmontarse al cambiar de vista.
        }
      }
      onTokenRef.current("");
    };
  }, [normalizedSiteKey, action]);

  useEffect(() => {
    if (!normalizedSiteKey) {
      lastResetKeyRef.current = resetKey;
      return;
    }
    if (resetKey === lastResetKeyRef.current) {
      return;
    }
    lastResetKeyRef.current = resetKey;
    onTokenRef.current("");
    if (widgetIdRef.current !== null && typeof window !== "undefined" && window.turnstile?.reset) {
      try {
        window.turnstile.reset(widgetIdRef.current);
      } catch {
        // Si el widget aún no terminó de montar, se limpia el token y se espera nuevo desafío.
      }
    }
  }, [normalizedSiteKey, resetKey]);

  if (!normalizedSiteKey) {
    return null;
  }

  return <div ref={containerRef} data-turnstile-action={action} className="flex justify-center" />;
}
