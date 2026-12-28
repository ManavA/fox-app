export const attentionTones = {
  input: [660, 880],
  completion: [523, 659, 784],
  failed: [392, 294],
} as const;

export const attentionToneStep = 0.095;
export const attentionNoteLength = 0.15;
export const attentionNoteAttack = 0.015;

export function attentionSoundName(kind: keyof typeof attentionTones) {
  return `fox_attention_${kind}` as const;
}
