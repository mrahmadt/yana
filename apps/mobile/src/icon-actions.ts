import * as QuickActions from 'expo-quick-actions';
import { Platform } from 'react-native';
import { type IconAction, isChatPath } from './messages';

// The names of Apple's symbols, and of the pictures in app.config.ts.
const ICONS = Platform.select({
  ios: { chat: 'symbol:message', dictate: 'symbol:mic' },
  default: { chat: 'action_chat', dictate: 'action_dictate' },
});

// The phone keeps them while the app is closed. Not every launcher has them, and then nothing happens.
export const offerActions = (actions: IconAction[]) =>
  QuickActions.setItems(
    actions.map(({ id, title, subtitle, path }) => ({ id, title, subtitle, icon: ICONS[id], params: { path } })),
  ).catch(() => {});

const pathOf = (action: QuickActions.Action | undefined) =>
  isChatPath(action?.params?.path) ? action.params.path : null;

// The page of the action that started the app.
export const startAction = () => pathOf(QuickActions.initial);

export const onAction = (open: (path: string) => void) =>
  QuickActions.addListener((action) => {
    const path = pathOf(action);
    if (path) open(path);
  });
