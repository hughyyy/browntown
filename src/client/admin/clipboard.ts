/**
 * Copying one-time links. The async Clipboard API is preferred; when the
 * browser refuses it (unfocused window, missing permission), fall back to
 * selecting the readonly input and the legacy copy command.
 */
export async function copyText(text: string, input: HTMLInputElement | null): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    input?.focus();
    input?.select();
    try {
      return document.execCommand("copy");
    } catch {
      return false;
    }
  }
}
