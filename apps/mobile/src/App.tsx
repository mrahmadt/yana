import { clarity } from '@app/design/native';
import { File, Paths } from 'expo-file-system';
import { useState } from 'react';
import { KeyboardAvoidingView, Linking, Platform, Pressable, Text, TextInput, useColorScheme } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';
import en from '../../web/src/locales/en.json';

// Step 0, the feasibility check: one field for the server's address, then the server's own web screens. The real
// connection screens come in step 1.
const text = en.desktop.connect;
const saved = new File(Paths.document, 'server.txt');

function readServer(): string | null {
  return saved.exists ? saved.textSync().trim() || null : null;
}

// The address as an origin, or null when it is not a web address.
function originOf(input: string): string | null {
  const value = input.trim();
  try {
    const url = new URL(/^https?:\/\//i.test(value) ? value : `http://${value}`);
    return url.host ? `${url.protocol}//${url.host}` : null;
  } catch {
    return null;
  }
}

export function App() {
  const theme = useColorScheme() === 'dark' ? 'dark' : 'light';
  const colors = clarity.colors[theme];
  const button = clarity.buttons[theme].primary;
  const [server, setServer] = useState(readServer);
  const [address, setAddress] = useState('');
  const [invalid, setInvalid] = useState(false);

  const connect = () => {
    const origin = originOf(address);
    setInvalid(!origin);
    if (!origin) return;
    saved.write(origin);
    setServer(origin);
  };

  return (
    <SafeAreaProvider>
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.canvas }}>
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          {server ? (
            // The library's types need the extra props named: without `<object>` every prop is refused.
            <WebView<object>
              source={{ uri: server }}
              style={{ flex: 1, backgroundColor: colors.canvas }}
              sharedCookiesEnabled
              allowsInlineMediaPlayback
              mediaPlaybackRequiresUserAction={false}
              // Only the person's own server is ever shown here, so it may use the microphone and camera once the
              // phone has allowed them to Yana.
              mediaCapturePermissionGrantType="grant"
              setSupportMultipleWindows={false}
              allowsBackForwardNavigationGestures
              // The view stays on the server; any other link opens in the phone's browser.
              onShouldStartLoadWithRequest={(request) => {
                if (request.url.startsWith(`${server}/`) || request.url === server) return true;
                if (/^(https?|mailto|tel):/i.test(request.url)) void Linking.openURL(request.url);
                return false;
              }}
            />
          ) : (
            <>
              <Text style={{ ...clarity.text.label, color: colors.ink, margin: clarity.gutter.compact }}>
                {text.address}
              </Text>
              <TextInput
                value={address}
                onChangeText={setAddress}
                onSubmitEditing={connect}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                accessibilityLabel={text.address}
                style={{
                  ...clarity.text.body,
                  lineHeight: undefined,
                  color: colors.ink,
                  backgroundColor: colors.panel,
                  borderColor: colors['control-border'],
                  borderWidth: 1,
                  borderRadius: clarity.radius.control,
                  minHeight: clarity.control['native-height'],
                  marginHorizontal: clarity.gutter.compact,
                  paddingHorizontal: clarity.space[2],
                }}
              />
              {invalid && (
                <Text style={{ ...clarity.text.supporting, color: colors.danger, margin: clarity.gutter.compact }}>
                  {text.invalid}
                </Text>
              )}
              <Pressable
                onPress={connect}
                accessibilityRole="button"
                style={({ pressed }) => ({
                  backgroundColor: button[pressed ? 'pressed' : 'rest'].fill,
                  borderRadius: clarity.radius.control,
                  minHeight: clarity.control['native-height'],
                  margin: clarity.gutter.compact,
                  alignItems: 'center',
                  justifyContent: 'center',
                })}
              >
                <Text style={{ ...clarity.text.label, color: button.rest.ink }}>{text.submit}</Text>
              </Pressable>
            </>
          )}
        </KeyboardAvoidingView>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}
