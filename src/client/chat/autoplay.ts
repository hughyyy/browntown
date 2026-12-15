/**
 * The one-shot handoff from a voice note that ended naturally to the next
 * consecutive note (`FR-45`). A shared request keeps player components from
 * needing a parent-owned queue: only the player whose attachment id matches
 * takes it, and a navigation clears it.
 */
import { ref } from "vue";

export interface VoiceAutoplayRequest {
  conversationId: number;
  attachmentId: number;
}

export const voiceAutoplayRequest = ref<VoiceAutoplayRequest | null>(null);

export function requestVoiceAutoplay(conversationId: number, attachmentId: number): void {
  voiceAutoplayRequest.value = { conversationId, attachmentId };
}

export function clearVoiceAutoplay(): void {
  voiceAutoplayRequest.value = null;
}

/** Reads and clears a matching request; other players leave it untouched. */
export function takeVoiceAutoplay(conversationId: number, attachmentId: number): boolean {
  const request = voiceAutoplayRequest.value;
  if (request === null) return false;
  if (request.conversationId !== conversationId || request.attachmentId !== attachmentId) {
    return false;
  }
  voiceAutoplayRequest.value = null;
  return true;
}
