import { createContext, useContext, useState } from 'react';
import { ActivityIndicator, Alert, Image, Modal, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { StorageAccessFramework, EncodingType } from 'expo-file-system/legacy';
import type { Connection } from './gateway';
import { ActionButton, Icon, IconButton, useColors } from './ui';

export const DeliveryConnection = createContext<Connection | null>(null);

async function download(connection: Connection, path: string) {
  const route = connection.paired ? '/mobile/delivery' : '/api/files/download';
  const response = await fetch(connection.url + route + '?path=' + encodeURIComponent(path), {
    headers: { Authorization: 'Bearer ' + connection.token }, credentials: 'omit', redirect: 'error',
  });
  if (!response.ok) throw new Error('File unavailable');
  const blob = await response.blob();
  if (blob.size > 16 * 1024 * 1024) throw new Error('Too large');
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reject;
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.readAsDataURL(blob);
  });
}

export function Delivery({ path, label }: { path: string; label?: string }) {
  const connection = useContext(DeliveryConnection);
  const colors = useColors();
  const inline = /^data:image\/(png|jpeg|webp|gif);base64,/i.test(path);
  const remote = /^https:\/\//i.test(path);
  const local = /^(?:[A-Za-z]:[\\/]|\/(?!\/))/.test(path);
  const name = inline ? 'Image' : path.split(/[\\/]/).pop() || 'File';
  const ext = name.split('.').pop()?.toLowerCase() || '';
  const picture = /^(png|jpe?g|gif|webp)$/.test(ext);
  const [uri, setUri] = useState(inline ? path : '');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [zoom, setZoom] = useState(false);

  async function open() {
    if (busy) return;
    setFailed(false);
    if (remote || inline) { setUri(path); return; }
    if (!connection || !local) { setFailed(true); return; }
    setBusy(true);
    try {
      const data = await download(connection, path);
      if (picture) {
        setUri('data:image/' + (ext === 'jpg' ? 'jpeg' : ext) + ';base64,' + data);
      } else if (Platform.OS === 'android') {
        const access = await StorageAccessFramework.requestDirectoryPermissionsAsync();
        if (!access.granted) return;
        const mime = ext === 'pdf' ? 'application/pdf' : 'application/octet-stream';
        const file = await StorageAccessFramework.createFileAsync(access.directoryUri, name, mime);
        await StorageAccessFramework.writeAsStringAsync(file, data, { encoding: EncodingType.Base64 });
        Alert.alert('File saved', name);
      } else setFailed(true);
    } catch { setFailed(true); } finally { setBusy(false); }
  }
  if (uri && !failed) return <View>
    <Pressable accessibilityRole="imagebutton" accessibilityLabel={label || name} onPress={() => setZoom(true)}>
      <Image source={{ uri }} resizeMode="contain" onError={() => setFailed(true)}
        style={{ height: 192, minWidth: 160, borderRadius: 10, backgroundColor: colors.grouped }} />
    </Pressable>
    <Modal visible={zoom} animationType="fade" onRequestClose={() => setZoom(false)}>
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }}>
        <IconButton label="Close image" name="close" onPress={() => setZoom(false)} />
        <ScrollView maximumZoomScale={5} contentContainerStyle={{ flex: 1 }}>
          <Image source={{ uri }} resizeMode="contain" style={{ flex: 1 }} />
        </ScrollView>
      </SafeAreaView>
    </Modal>
  </View>;
  return <View style={{ backgroundColor: colors.grouped, borderRadius: 12, padding: 10 }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <Icon name={remote || inline || picture ? 'image-outline' : 'document-outline'} />
      <Text selectable numberOfLines={2} style={{ color: colors.text, flex: 1 }}>{label || name}</Text>
      {busy ? <ActivityIndicator /> : <ActionButton quiet label={remote || inline || picture ? 'View' : 'Save'} onPress={() => void open()} />}
    </View>
    {remote && <Text numberOfLines={1} style={{ color: colors.secondary }}>{path.split('/')[2]}</Text>}
    {failed && <Text selectable style={{ color: colors.warning }}>Unavailable on this device. {local ? path : ''}</Text>}
  </View>;
}
