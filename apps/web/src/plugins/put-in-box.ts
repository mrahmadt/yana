import { createContext } from 'react';

// Puts a message that a plugin's view suggests in the chat's message box, after what is typed there. Apart from the
// view, which loads only in a chat that has one.
export const PutInBox = createContext<((text: string) => void) | null>(null);
