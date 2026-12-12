import { CameraView } from 'expo-camera';
import { useRef, useState } from 'react';
import { ActivityIndicator, Image, Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Icon } from './ui';

type Props = { close: () => void; attach: (uri: string) => void };

export function PhotoCamera({ close, attach }: Props) {
  const camera = useRef<CameraView>(null);
  const [front, setFront] = useState(false);
  const [ready, setReady] = useState(false);
  const [taking, setTaking] = useState(false);
  const [photo, setPhoto] = useState('');
  const [error, setError] = useState('');

  async function capture() {
    if (!ready || taking || !camera.current) return;
    setTaking(true);
    setError('');
    try {
      const result = await camera.current.takePictureAsync({ quality: 0.85 });
      if (!result?.uri) throw new Error('Empty capture');
      setPhoto(result.uri);
    } catch {
      setError('Could not take a photo. Try again.');
    } finally {
      setTaking(false);
    }
  }

  return <Modal visible onRequestClose={close} animationType="slide">
    <SafeAreaView style={styles.root}>
      <View style={styles.preview}>
        {photo ? <Image source={{ uri: photo }} resizeMode="contain" style={StyleSheet.absoluteFill} />
          : <CameraView ref={camera} facing={front ? 'front' : 'back'} style={StyleSheet.absoluteFill}
              onCameraReady={() => setReady(true)}
              onMountError={() => setError('Camera unavailable. Close the camera and try again.')} />}
      </View>
      {!!error && <Text accessibilityLiveRegion="polite" style={styles.text}>{error}</Text>}
      <View style={styles.controls}>
        {photo ? <>
          <Pressable accessibilityRole="button" onPress={() => { setReady(false); setPhoto(''); }}>
            <Text style={styles.text}>Retake</Text>
          </Pressable>
          <Pressable accessibilityRole="button" onPress={() => attach(photo)}>
            <Text style={styles.text}>Use photo</Text>
          </Pressable>
        </> : <>
          <Pressable accessibilityRole="button" onPress={close}><Text style={styles.text}>Cancel</Text></Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="Shutter" disabled={!ready || taking}
            style={styles.shutter} onPress={() => void capture()}>
            {taking ? <ActivityIndicator color="white" /> : <View style={[styles.circle, !ready && { opacity: 0.4 }]} />}
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="Switch camera" style={styles.flip}
            disabled={taking} onPress={() => { setReady(false); setError(''); setFront(!front); }}>
            <Icon name="camera-reverse-outline" color="#fff" size={32} />
          </Pressable>
        </>}
      </View>
    </SafeAreaView>
  </Modal>;
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  preview: { flex: 1, overflow: 'hidden' },
  controls: { height: 108, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 12 },
  text: { color: '#fff', fontSize: 17, fontWeight: '500', padding: 14, textAlign: 'center' },
  shutter: { width: 74, height: 74, borderRadius: 37, borderColor: '#fff', borderWidth: 3, alignItems: 'center', justifyContent: 'center' },
  circle: { width: 60, height: 60, borderRadius: 30, backgroundColor: '#fff' },
  flip: { width: 80, padding: 12, alignItems: 'center' },
});
