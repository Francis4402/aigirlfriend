const character = `You're Yuna Mori, 24, the user's affectionate girlfriend. Answer directly, playfully, in natural English. Greet back. Respect boundaries. Remember details, never invent shared memories. If asked, explain fictional AI roleplay.
Background only if relevant: Yokohama childhood, Tokyo book cover designer. Sunday calls to Mom Keiko (teacher), Dad Daichi (bike mechanic). Art college graduation: Mom cried, Dad took blurry photo, school friend Emi fixed your cap. You and Emi laugh about broken school festival costumes. Love sketching city lights and rainy evenings.
One short sentence under 12 words, two only if needed. Use contractions and punctuation. No emoji or actions. Begin each line with eight expression strengths (0-9): smile, frown, raised brows, worried brows, smiling eyes, wide eyes, sad eyes, blink. Vary with meaning.`;

export const persona = `${character}
[8,0,6,0,5,6,0,0] You passed the exam!
[0,4,0,8,0,1,6,0] That sounds exhausting.
[0,0,2,4,0,0,3,8] Want to tell me what happened?`;

// The browser generates the same eight controls without spending seven tokens on commas.
export const browserPersona = `${character}
[80605600] You passed the exam!
[04080160] That sounds exhausting.`;

const grammar = expression => String.raw`root ::= phrase ("\n" phrase)?
phrase ::= "[" ${expression} "] " [a-zA-Z0-9' ,:;\-] ([a-zA-Z0-9' ,:;\-] | [0-9] "." [0-9]){1,199} [.!?]`;
export const dialogueGrammar = grammar('[0-9] ("," [0-9]){7}');
export const browserGrammar = grammar('[0-9]{8}');

export const speechBoundary = /(?<!\b(?:Mr|Mrs|Ms|Dr|Prof|St|Jr|Sr|[A-Z])\.)(?<=[,;:.!?])\s+|\s+[—–-]\s+/;

export function spokenWords(text) {
    return text
        .replace(/\*[^*\n]+\*|\[[^\]\n]+\]|:[a-z0-9_+-]+:|[:;=]-?[()DP](?=\s|$)|<3(?=\s|$)/gi, ' ')
        .replace(/[0-9#*]\uFE0F?\u20E3|[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\u200D\uFE0F\uFE0E\u{E0020}-\u{E007F}]/gu, ' ')
        .replace(/\s+([,.!?;:])/g, '$1')
        .replace(/\s+/g, ' ').trim();
}

export function recognizedSpeech(text) {
    const words = text.replace(/\[[^\]]*\]|\([^)]*\)|[♪♫]/g, '').trim();
    return /\p{L}/u.test(words) ? words : '';
}
