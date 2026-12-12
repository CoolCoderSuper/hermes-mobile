import { CameraView, useCameraPermissions } from 'expo-camera';
import { useEffect, useRef } from 'react';
import { Linking, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { isPairingCode } from './pairing';
import { ActionButton, IconButton, useColors } from './ui';

export function PairScanner({ onScan, onClose }: { onScan: (code: string) => void; onClose: () => void }) {
  const colors = useColors();
  const [permission, request, check] = useCameraPermissions();
  const requested = useRef(false);

  useEffect(() => {
    if (!permission || permission.granted || !permission.canAskAgain || requested.current) return;
    requested.current = true;
    void request();
  }, [permission, request]);

  return <SafeAreaView edges={['left', 'right', 'bottom']} style={[styles.root, { backgroundColor: colors.background }]}>
    <View style={styles.header}>
      <Text style={[styles.title, { color: colors.text }]}>Scan QR code</Text>
      <IconButton name="close" label="Close scanner" onPress={onClose} />
    </View>
    <Text style={[styles.detail, { color: colors.secondary }]}>
      Open Hermes Mobile on your PC and center the code in the frame.
    </Text>
    <View style={styles.center}>
      {permission?.granted ? <View style={[styles.frame, { borderColor: colors.accent }]}>
        <CameraView style={StyleSheet.absoluteFill} barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
          onBarcodeScanned={({ data }) => { if (isPairingCode(data)) onScan(data); }} />
      </View> : permission && <View style={styles.permission}>
        <Text style={[styles.detail, { color: colors.text }]}>Allow camera access to scan the code.</Text>
        <ActionButton label={permission.canAskAgain ? 'Allow camera' : 'Open settings'}
          onPress={() => permission.canAskAgain ? void request() : void Linking.openSettings()} />
        {!permission.canAskAgain && <ActionButton quiet label="Check permission" onPress={() => void check()} />}
      </View>}
    </View>
    <Text style={[styles.detail, styles.footer, { color: colors.secondary }]}>Only scan a code from a computer you trust.</Text>
  </SafeAreaView>;
}

const styles = StyleSheet.create({
  root: { flex: 1, paddingHorizontal: 22 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginVertical: 12 },
  title: { fontSize: 25, fontWeight: '700', letterSpacing: -0.6 },
  detail: { fontSize: 16, lineHeight: 23 },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center', paddingVertical: 20 },
  frame: { width: '100%', maxWidth: 380, aspectRatio: 1, borderRadius: 28, borderWidth: 3, overflow: 'hidden' },
  permission: { gap: 14 },
  footer: { textAlign: 'center', fontSize: 14, paddingBottom: 22 },
});
