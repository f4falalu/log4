/**
 * Structured error extraction for Supabase edge function calls.
 *
 * supabase-js wraps any non-2xx response in a FunctionsHttpError whose
 * `.message` is only "Edge Function returned a non-2xx status code". The useful
 * part — our own `{ error: <code>, message: <text> }` body — is on
 * `.context`, which is the raw Response. Without this helper every edge
 * function failure surfaces to the user as the same meaningless string.
 *
 * Extracted from VehicleCopilotStep so every edge function client shares it.
 */

export interface EdgeFunctionErrorState {
  /** Our own error code from the function's body, e.g. 'provider_not_configured'. */
  code: string;
  message: string;
}

/** Messages shared by every AI edge function. Callers can add their own. */
export const COMMON_EDGE_FALLBACKS: Record<string, string> = {
  provider_not_configured:
    'No API key is set for the AI provider. An administrator needs to configure it first.',
  provider_auth_failed:
    'The configured AI provider key was rejected. An administrator needs to check it.',
  rate_limited: 'The AI provider is rate limited right now. Wait a moment and try again.',
  unknown_model:
    'The configured AI model is not recognised by the provider. Check the model in Settings → AI.',
};

export async function parseFunctionError(
  fnError: unknown,
  fallbacks: Record<string, string> = {},
  genericMessage = 'The request failed.',
): Promise<EdgeFunctionErrorState> {
  const context = (fnError as { context?: Response })?.context;

  if (context && typeof context.json === 'function') {
    try {
      const body = await context.json();
      const code: string = body?.error ?? 'unknown_error';
      const message: string =
        body?.message ?? fallbacks[code] ?? COMMON_EDGE_FALLBACKS[code] ?? genericMessage;
      return { code, message };
    } catch {
      // Body wasn't JSON (a gateway error page, or an empty body) — fall through.
    }
  }

  return {
    code: 'unknown_error',
    message: (fnError as Error)?.message ?? genericMessage,
  };
}
