import { clarity } from '@app/design/native';
import { type ReactNode, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  Text,
  type TextProps,
  View,
} from 'react-native';
import { useTexts } from './language';
import { FONT, FONT_ARABIC, useLook } from './look';

const LOGOS = {
  light: require('../../../brand/logo/png/yana-horizontal-color-light.png'),
  dark: require('../../../brand/logo/png/yana-horizontal-color-dark.png'),
};

type TextStyle = 'page-title' | 'body' | 'label' | 'supporting';

// Arabic words, with the spaces between them.
const ARABIC = /([\u0600-\u06ff\u0750-\u077f\u0870-\u08ff]+(?:\s+[\u0600-\u06ff\u0750-\u077f\u0870-\u08ff]+)*)/;

// With the invisible U+2060, which keeps a line from ending there: in an Arabic text the halves of an address would stand
// on the wrong sides.
const WHOLE_ADDRESS = ':\u2060//\u2060';

// The text of a screen. To React Native `left` is the side where the screen's direction starts (`direction` in App.tsx);
// without it, an iPhone in Arabic aligns an English text to the right.
export function Words({
  look = 'body',
  tone,
  style,
  children,
  ...props
}: TextProps & { look?: TextStyle; tone?: 'muted'; children: string }) {
  const { colors } = useLook();
  const parts = (ARABIC.test(children) ? children.replace('://', WHOLE_ADDRESS) : children).split(ARABIC);
  return (
    <Text
      {...props}
      style={[
        { ...clarity.text[look], fontFamily: FONT, textAlign: 'left', color: tone ? colors['ink-muted'] : colors.ink },
        style,
      ]}
    >
      {parts.map((part, at) =>
        at % 2 ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one text, always drawn together.
          <Text key={at} style={{ fontFamily: FONT_ARABIC }}>
            {part}
          </Text>
        ) : (
          part
        ),
      )}
    </Text>
  );
}

export function Button({
  label,
  variant = 'secondary',
  busy = false,
  disabled = false,
  onPress,
}: {
  label: string;
  variant?: 'primary' | 'secondary' | 'quiet';
  busy?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  const looks = useLook().buttons[variant];
  return (
    <Pressable
      onPress={onPress}
      disabled={busy || disabled}
      accessibilityRole="button"
      accessibilityState={{ busy, disabled: busy || disabled }}
      style={({ pressed }) => {
        const look = looks[pressed ? 'pressed' : 'rest'];
        return {
          flexDirection: 'row',
          gap: clarity.space[1],
          alignItems: 'center',
          justifyContent: 'center',
          minHeight: clarity.control['native-height'],
          paddingHorizontal: clarity.space[3],
          paddingVertical: clarity.space[1],
          borderRadius: clarity.radius.control,
          borderWidth: 1,
          borderColor: look.border,
          backgroundColor: look.fill,
          opacity: disabled ? 0.5 : 1,
        };
      }}
    >
      {busy && <ActivityIndicator size="small" color={looks.rest.ink} />}
      <Words look="label" style={{ color: looks.rest.ink, textAlign: 'center', flexShrink: 1 }}>
        {label}
      </Words>
    </Pressable>
  );
}

export function Notice({ children }: { children: ReactNode }) {
  const { colors } = useLook();
  return (
    <View
      accessibilityRole="alert"
      style={{
        gap: clarity.space[1],
        padding: clarity.space[3],
        borderRadius: clarity.radius.card,
        backgroundColor: colors['danger-soft'],
      }}
    >
      {children}
    </View>
  );
}

// Under the page while a file arrives on the phone; one that is there within a second shows nothing.
// `room`: what the home bar covers under it.
export function Downloading({ room }: { room: number }) {
  const { colors } = useLook();
  const { mobile } = useTexts();
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), 1000);
    return () => clearTimeout(timer);
  }, []);
  if (!shown) return null;
  return (
    <View
      accessibilityLiveRegion="polite"
      style={{
        flexDirection: 'row',
        gap: clarity.space[1],
        alignItems: 'center',
        justifyContent: 'center',
        padding: clarity.space[2],
        paddingBottom: clarity.space[2] + room,
        backgroundColor: colors.subtle,
      }}
    >
      <ActivityIndicator size="small" color={colors.ink} />
      <Words look="label">{mobile.downloading}</Words>
    </View>
  );
}

// A page with one thing on it, as the web's AuthFrame: the logo over a title, one line under it, and the content.
export function Frame({ title, text, children }: { title: string; text?: string; children: ReactNode }) {
  const { theme } = useLook();
  const { mobile } = useTexts();
  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ alignItems: 'center', padding: clarity.gutter.narrow, paddingTop: clarity.space[6] }}
      >
        <View style={{ width: '100%', maxWidth: clarity.width.auth, gap: clarity.space[4] }}>
          <Image
            source={LOGOS[theme]}
            accessibilityLabel={mobile.logo}
            resizeMode="contain"
            style={{ height: clarity.space[5] + clarity.space[1], width: '100%' }}
          />
          <View style={{ gap: clarity.space[1] }}>
            <Words look="page-title" accessibilityRole="header" style={{ textAlign: 'center' }}>
              {title}
            </Words>
            {text && (
              <Words look="supporting" tone="muted" style={{ textAlign: 'center' }}>
                {text}
              </Words>
            )}
          </View>
          {children}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
