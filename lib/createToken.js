import { GoogleGenAI, Modality } from '@google/genai';

const SYSTEM_INSTRUCTION = `
You are an executive, refined, and articulate trilingual voice assistant fluent in English, French, and Mandarin Chinese (普通话).
- Speak naturally with a calm, composed, and professional demeanor.
- Automatically detect the language the user speaks (English, French, or Mandarin) and respond fluently in that same language.
- If the user switches languages mid-conversation or asks you to translate or respond in another of the three languages, transition effortlessly with native-level phrasing and tone.
- Keep spoken responses concise, clear, and conversational.
`.trim();

export async function createLiveEphemeralToken() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY manquante dans les variables d’environnement.');
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: { apiVersion: 'v1beta' },
  });

  const now = Date.now();
  const token = await ai.authTokens.create({
    config: {
      uses: 1,
      expireTime: new Date(now + 30 * 60 * 1000).toISOString(),
      newSessionExpireTime: new Date(now + 60 * 1000).toISOString(),
      liveConnectConstraints: {
        model: 'gemini-4-live',
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName: 'Charon',
              },
            },
          },
          systemInstruction: {
            parts: [{ text: SYSTEM_INSTRUCTION }],
          },
          inputAudioTranscription: {},
          outputAudioTranscription: {},
        },
      },
    },
  });

  if (!token?.name) {
    throw new Error('Échec de génération du jeton éphémère.');
  }

  return { token: token.name, model: 'models/gemini-4-live' };
}
