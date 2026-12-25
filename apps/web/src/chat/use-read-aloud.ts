import { type ReadAloudView, type ReplySpeech, speakable, type VoiceChoice } from '@app/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { i18n } from '../i18n';
import { findDeviceVoice, speakOnDevice, stopDevice, useDeviceVoices, voiceFor } from './device-voice';

// A silent sound. Played during the tap, it lets the page play the reply's sound later: Safari on the iPhone plays
// sound only when a tap starts it, and the reply's sound arrives after the server has made it.
const SILENCE = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';

export type ReadAloud = {
  // The reply being read, and whether its sound is still on its way.
  reading: { id: string; phase: 'loading' | 'reading' } | null;
  // The reply that could not be read.
  failed: string | null;
  // `voice`: the voice of the assistant that wrote it.
  start: (message: { id: string; text: string }, voice: VoiceChoice | null) => void;
  stop: () => void;
};

// Reads one reply of a chat aloud at a time, piece after piece. With the server's voice, the next piece is asked for
// while one plays; with the device's, the browser reads it, in the assistant's voice when this device has it and it speaks the
// reply's language.
export function useReadAloud(chatId: string | null, mode: ReadAloudView): ReadAloud {
  const [reading, setReading] = useState<ReadAloud['reading']>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const run = useRef(0);
  const player = useRef<HTMLAudioElement | null>(null);
  const device = mode.mode === 'device';
  const deviceVoices = useDeviceVoices(device);

  const stop = useCallback(() => {
    run.current += 1;
    player.current?.pause();
    if (device) stopDevice();
    setReading(null);
  }, [device]);

  const start = useCallback(
    ({ id: messageId, text }: { id: string; text: string }, voice: VoiceChoice | null) => {
      if (!chatId) return;
      stop();
      const mine = run.current;
      setFailed(null);
      if (device) {
        setReading({ id: messageId, phase: 'reading' });
        const words = speakable(text);
        const chosen = findDeviceVoice(deviceVoices, voice, mode.voice);
        speakOnDevice(words, voiceFor(words, deviceVoices, chosen, i18n.language), (ok) => {
          if (run.current !== mine) return;
          setReading(null);
          if (!ok) setFailed(messageId);
        });
        return;
      }
      setReading({ id: messageId, phase: 'loading' });
      const audio = player.current ?? new Audio();
      player.current = audio;
      audio.src = SILENCE;
      audio.play().catch(() => {});
      const piece = (index: number) => {
        const asked = api<ReplySpeech>('POST', `/api/chats/${chatId}/messages/${messageId}/speech`, { piece: index });
        // Asked ahead: a stop meanwhile leaves it unread.
        asked.catch(() => {});
        return asked;
      };
      const play = (src: string) =>
        new Promise<void>((resolve, reject) => {
          audio.onended = () => resolve();
          audio.onerror = () => reject(new Error(i18n.t('chat.soundFailed')));
          audio.src = src;
          audio.play().catch(reject);
        });
      void (async () => {
        try {
          let next = piece(0);
          for (let index = 0, total = 1; index < total; index += 1) {
            const got = await next;
            if (run.current !== mine) return;
            total = got.pieces;
            if (index + 1 < total) next = piece(index + 1);
            setReading({ id: messageId, phase: 'reading' });
            await play(`data:${got.mimeType};base64,${got.data}`);
            if (run.current !== mine) return;
          }
          setReading(null);
        } catch {
          if (run.current !== mine) return;
          setReading(null);
          setFailed(messageId);
        }
      })();
    },
    [chatId, stop, device, deviceVoices, mode.voice],
  );

  // Leaving the chat stops the reading.
  useEffect(() => stop, [stop]);

  return { reading, failed, start, stop };
}
