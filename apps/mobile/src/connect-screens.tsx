import { clarity } from '@app/design/native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useEffect, useRef, useState } from 'react';
import { BackHandler, Keyboard, Linking, Platform, TextInput, View } from 'react-native';
import { type ConnectProblem, checkServer } from '../../desktop/src/connect';
import en from '../../web/src/locales/en.json';
import { phoneFetcher } from './fetcher';
import { FONT, useLook } from './look';
import { readCode } from './messages';
import { Button, Frame, Notice, Words } from './ui';

const words = en.desktop.connect;

// Which Yana server to open: typed, or read from the QR code of Settings › Phone app.
export function ConnectScreen({
  current,
  onConnect,
  onCancel,
}: {
  current: string | null;
  // `open`: the page that the QR code leads to, which signs this phone in.
  onConnect: (server: string, open: string | null) => void;
  // Back to the server that is open; none on the first start.
  onCancel?: () => void;
}) {
  const { colors } = useLook();
  const [address, setAddress] = useState(current ?? '');
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [problem, setProblem] = useState<ConnectProblem | null>(null);
  useBack(onCancel);

  const connect = async (typed: string, open: string | null = null) => {
    Keyboard.dismiss();
    setBusy(true);
    setProblem(null);
    const result = await checkServer(typed, phoneFetcher);
    setBusy(false);
    if (result.ok) onConnect(result.server, open);
    else setProblem(result.problem);
  };

  if (scanning)
    return (
      <ScanScreen
        onCancel={() => setScanning(false)}
        onScan={(server, open) => {
          setScanning(false);
          setAddress(server);
          void connect(server, open);
        }}
      />
    );

  return (
    <Frame title={words.title} text={en.mobile.connect.text}>
      {problem === 'unreachable' && (
        <Notice>
          <Words>{en.mobile.connect.unreachable}</Words>
          {Platform.OS === 'ios' && <Words>{en.mobile.localNetwork}</Words>}
        </Notice>
      )}
      {problem === 'not-yana' && (
        <Notice>
          <Words>{words.notYana}</Words>
        </Notice>
      )}
      <View style={{ gap: clarity.space[0] }}>
        <Words look="label">{words.address}</Words>
        <TextInput
          value={address}
          onChangeText={setAddress}
          onSubmitEditing={() => address.trim() && void connect(address)}
          autoCapitalize="none"
          autoCorrect={false}
          inputMode="url"
          textContentType="URL"
          returnKeyType="go"
          accessibilityLabel={words.address}
          accessibilityHint={words.addressHint}
          style={{
            fontFamily: FONT,
            fontSize: clarity.text.body.fontSize,
            color: colors.ink,
            backgroundColor: colors.panel,
            borderColor: problem === 'invalid' ? colors.danger : colors['control-border'],
            borderWidth: 1,
            borderRadius: clarity.radius.control,
            minHeight: clarity.control['native-height'],
            paddingHorizontal: clarity.space[2],
          }}
        />
        <Words
          look="supporting"
          tone="muted"
          accessibilityRole={problem === 'invalid' ? 'alert' : undefined}
          style={problem === 'invalid' && { color: colors.danger }}
        >
          {problem === 'invalid' ? words.invalid : words.addressHint}
        </Words>
      </View>
      <View style={{ gap: clarity.space[2] }}>
        <Button
          label={words.submit}
          variant="primary"
          busy={busy}
          disabled={!address.trim()}
          onPress={() => void connect(address)}
        />
        <Button label={en.mobile.connect.scan} disabled={busy} onPress={() => setScanning(true)} />
        {onCancel && <Button label={en.common.cancel} variant="quiet" disabled={busy} onPress={onCancel} />}
      </View>
      <View style={{ flexDirection: 'row', justifyContent: 'center', gap: clarity.space[3] }}>
        {(['privacy', 'terms'] as const).map((page) => (
          <Words
            key={page}
            look="supporting"
            tone="muted"
            accessibilityRole="link"
            style={{ textDecorationLine: 'underline', paddingVertical: clarity.space[1] }}
            onPress={() => void Linking.openURL(`https://yana-assistants.com/${page}`).catch(() => {})}
          >
            {en.settings.phone[page]}
          </Words>
        ))}
      </View>
    </Frame>
  );
}

function ScanScreen({
  onScan,
  onCancel,
}: {
  onScan: (server: string, open: string | null) => void;
  onCancel: () => void;
}) {
  const [permission, ask] = useCameraPermissions();
  const [wrong, setWrong] = useState(false);
  // The camera reads the same code many times a second.
  const read = useRef(false);
  useBack(onCancel);

  useEffect(() => {
    if (permission && !permission.granted && permission.canAskAgain) void ask();
  }, [permission, ask]);

  return (
    <Frame title={en.mobile.scan.title} text={en.mobile.scan.text}>
      {permission?.granted ? (
        <View style={{ aspectRatio: 1, borderRadius: clarity.radius.card, overflow: 'hidden' }}>
          <CameraView
            style={{ flex: 1 }}
            barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={({ data }) => {
              if (read.current) return;
              const code = readCode(data);
              setWrong(!code);
              if (!code) return;
              read.current = true;
              onScan(code.server, code.open);
            }}
          />
        </View>
      ) : (
        permission && (
          <>
            <Words>{en.mobile.scan.refused}</Words>
            <Button
              label={permission.canAskAgain ? en.mobile.scan.allow : en.mobile.openSettings}
              onPress={() => void (permission.canAskAgain ? ask() : Linking.openSettings())}
            />
          </>
        )
      )}
      {wrong && (
        <Notice>
          <Words>{en.mobile.scan.notAddress}</Words>
        </Notice>
      )}
      <Button label={en.common.cancel} variant="quiet" onPress={onCancel} />
    </Frame>
  );
}

export function UnreachableScreen({
  server,
  onRetry,
  onChange,
}: {
  server: string;
  onRetry: () => void;
  onChange: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const retry = async () => {
    setBusy(true);
    const result = await checkServer(server, phoneFetcher);
    setBusy(false);
    if (result.ok) onRetry();
  };
  return (
    <Frame title={en.desktop.unreachable.title} text={server}>
      <Words>{en.mobile.unreachableText}</Words>
      {Platform.OS === 'ios' && <Words>{en.mobile.localNetwork}</Words>}
      <View style={{ gap: clarity.space[2] }}>
        <Button label={en.desktop.unreachable.retry} variant="primary" busy={busy} onPress={() => void retry()} />
        <Button label={en.desktop.unreachable.change} disabled={busy} onPress={onChange} />
      </View>
    </Frame>
  );
}

// Android's back button. Without a handler it leaves the app.
function useBack(handler?: () => void) {
  const newest = useRef(handler);
  newest.current = handler;
  useEffect(() => {
    const listener = BackHandler.addEventListener('hardwareBackPress', () => {
      newest.current?.();
      return newest.current !== undefined;
    });
    return () => listener.remove();
  }, []);
}
