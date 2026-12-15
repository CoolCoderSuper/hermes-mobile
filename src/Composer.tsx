import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { requireOptionalNativeModule } from 'expo';
import * as Clipboard from 'expo-clipboard';
import { useEffect, useRef, useState } from 'react';
import { Alert, Image, Keyboard, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import type { MobileRoutes } from '../App';
import { destination, target } from './chatDetails';
import { sizeLabel } from './attachments';
import { useDraft } from './drafts';
import type { ModelChoice } from './gateway';
import { feedback } from './haptics';
import { ModelPicker } from './ModelPicker';
import { PhotoCamera } from './PhotoCamera';
import { effortName, modelEfforts, type Speed } from './modelOptions';
import { Icon, IconButton, useColors, type IconName } from './ui';
import { useAttachments } from './useAttachments';
import type { Conversation } from './useHermes';

type Props = {
  hermes: Conversation['composer'];
  sessionId: string;
  existing: boolean;
  onCompose: () => void;
};

const PasteWrapper = Platform.OS !== 'web' && requireOptionalNativeModule('ExpoPasteInput')
  ? (require('expo-paste-input') as typeof import('expo-paste-input')).TextInputWrapper
  : null;

export function Composer({ hermes, sessionId, existing, onCompose }: Props) {
  const navigation = useNavigation<NativeStackNavigationProp<MobileRoutes, 'Chat'>>();
  const colors = useColors();
  const chat = hermes.chat;
  const online = hermes.status === 'online';
  const input = useRef<React.ComponentRef<typeof TextInput>>(null);
  const { draft, attachments, setDraft, append, remove, sent, warning } = useDraft(hermes.drafts, sessionId);
  const [expanded, setExpanded] = useState(false);
  const [picker, setPicker] = useState<'model' | 'effort' | null>(null);
  const [draftModel, setDraftModel] = useState<ModelChoice>();
  const [draftEffort, setDraftEffort] = useState<string | null>(null);
  const [draftSpeed, setDraftSpeed] = useState<Speed>();

  const model = chat ? (chat.model ? { model: chat.model, provider: chat.provider || '' } : undefined) : draftModel;
  const effort = chat ? chat.effort : draftEffort;
  const effortWire = chat?.effortWire;
  const effectiveEffort = effort || hermes.profileEffort || 'medium';
  const effortLabel = effortWire && effortWire !== effectiveEffort
    ? `${effortName(effectiveEffort)} → ${effortName(effortWire)}` : effortName(effectiveEffort);
  const speed = (chat ? chat.speed : draftSpeed ?? hermes.profileSpeed) ?? 'normal';
  const pickerMode = chat?.modelConfirmation ? 'model' : picker;
  const modelDisabled = !online || hermes.attaching || hermes.busy || (existing && !chat);

  useEffect(() => {
    if (existing) return;
    const focus = () => {
      if (navigation.isFocused()) input.current?.focus();
    };
    const unsubscribe = navigation.addListener('transitionEnd', event => {
      if (!event.data.closing) focus();
    });
    const fallback = setTimeout(focus, 350);
    return () => {
      unsubscribe();
      clearTimeout(fallback);
    };
  }, [navigation, existing]);

  const {
    attachmentError, setAttachmentError, picking, loadingAttachment, showCamera, setShowCamera,
    chooseFiles, choosePhoto, pasteFromClipboard, addImages,
  } = useAttachments({
    count: attachments.length, busy: hermes.busy, append,
    current: () => navigation.isFocused(), onAdded: onCompose,
  });

  async function send() {
    const text = draft.trim();
    if ((!text && !attachments.length) || loadingAttachment.current) return;
    const reviewed = target(chat);
    const platform = chat && destination(chat.source);
    if (platform) {
      const confirmed = await new Promise<boolean>(resolve => {
        const preview = [chat.title, text.slice(0, 250), attachments.length ? 'Attachments: ' + attachments.length : ''].filter(Boolean);
        Alert.alert(platform === 'Unknown destination' ? 'Send to an unknown destination?' : 'Send to ' + platform + '?',
          preview.join('\n\n'), [
            { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
            { text: chat.running ? 'Steer' : 'Send', onPress: () => resolve(true) },
          ], { cancelable: true, onDismiss: () => resolve(false) });
      });
      if (!confirmed || !navigation.isFocused()) return;
    }
    onCompose();
    setExpanded(false);
    const storedId = await hermes.send({ reviewed, text, attachments, model: draftModel, effort: draftEffort, speed: draftSpeed });
    if (storedId) {
      sent(storedId);
      setAttachmentError('');
      feedback('confirm');
    }
  }

  const messageInput = <TextInput ref={input} accessibilityLabel="Message Hermes" value={draft} onChangeText={setDraft}
    onFocus={onCompose}
    onPressIn={() => { if (input.current?.isFocused()) onCompose(); }}
    multiline placeholder="Message Hermes" placeholderTextColor={colors.secondary} cursorColor={colors.accent}
    style={[styles.input, !PasteWrapper && styles.inputWrapper, { backgroundColor: colors.grouped, color: colors.text }]} />;

  return <>
    <View style={[styles.composer, { backgroundColor: colors.surface, borderColor: colors.separator }]}>
      <View style={styles.composerOptions}>
        <Pressable accessibilityRole="button" accessibilityLabel={model?.model ? `Model, ${model.model}` : 'Choose model'}
          disabled={modelDisabled} onPress={() => { Keyboard.dismiss(); setPicker('model'); }}
          style={({ pressed }) => [styles.modelChip, pressed && { backgroundColor: colors.pressed }]}>
          <Text numberOfLines={1} style={[styles.modelText, { color: modelDisabled ? colors.secondary : colors.accent }]}>
            {model?.model.split('/').at(-1) || 'Model'}
          </Text>
          <Icon name="chevron-down" size={13} color={modelDisabled ? colors.secondary : colors.accent} />
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={`Effort, ${effortLabel}`} disabled={modelDisabled}
          onPress={() => { Keyboard.dismiss(); setPicker('effort'); }}
          style={({ pressed }) => [styles.modelChip, pressed && { backgroundColor: colors.pressed }]}>
          <Text numberOfLines={1} style={[styles.modelText, { color: modelDisabled ? colors.secondary : colors.accent }]}>
            {effortLabel}
          </Text>
          <Icon name="chevron-down" size={13} color={modelDisabled ? colors.secondary : colors.accent} />
        </Pressable>
        {chat?.usage && <Pressable accessibilityRole="button" accessibilityLabel="Context usage"
          style={{ minHeight: 44, marginLeft: 'auto', justifyContent: 'center', paddingHorizontal: 6 }}
          onPress={() => {
            const usage = chat.usage!;
            Alert.alert(usage.estimated ? 'Estimated context usage' : 'Context usage',
              usage.used.toLocaleString() + ' of ' + usage.limit.toLocaleString() + ' tokens used.\n' +
              (usage.limit - usage.used).toLocaleString() + ' remaining.');
          }}>
          <Text style={{ color: chat.usage.used / chat.usage.limit >= 0.8 ? colors.warning : colors.secondary }}>
            {chat.usage.estimated ? '~' : ''}{Math.round(100 * chat.usage.used / chat.usage.limit)}%
          </Text>
        </Pressable>}
      </View>
      {expanded && <View style={styles.attachmentOptions}>
        <AttachmentAction name="images-outline" label="Photos" onPress={() => { setExpanded(false); choosePhoto(false); }} />
        {Platform.OS !== 'web' && <AttachmentAction name="camera-outline" label="Camera" onPress={() => { setExpanded(false); choosePhoto(true); }} />}
        <AttachmentAction name="document-outline" label="Files" onPress={() => { setExpanded(false); chooseFiles(); }} />
        {Clipboard.isPasteButtonAvailable
          ? <Clipboard.ClipboardPasteButton accessibilityLabel="Paste image" acceptedContentTypes={['image']}
              displayMode="iconAndLabel" backgroundColor={colors.surface} foregroundColor={colors.accent}
              imageOptions={{ format: 'png' }} style={styles.attachmentAction}
              onPress={content => { setExpanded(false); if (content.type === 'image' && !hermes.busy) addImages([content.data]); }} />
          : <AttachmentAction name="clipboard-outline" label="Paste" onPress={() => { setExpanded(false); pasteFromClipboard(); }} />}
      </View>}
      {!!(attachmentError || warning) && <Text accessibilityLiveRegion="polite" style={[styles.attachmentError, { color: colors.danger }]}>{attachmentError || warning}</Text>}
      {attachments.length > 0 && <ScrollView horizontal keyboardShouldPersistTaps="handled" contentContainerStyle={styles.pastedImages}>
        {attachments.map((item, index) => <View key={item.id} style={[styles.attachment, { backgroundColor: colors.grouped }]}>
          {item.name ? <>
            <Icon name="document-text-outline" size={24} />
            <View style={styles.fileInfo}>
              <Text numberOfLines={1} ellipsizeMode="middle" style={{ color: colors.text, fontWeight: '600' }}>{item.name}</Text>
              <Text style={{ color: colors.secondary, fontSize: 12 }}>{sizeLabel(item.size)}</Text>
            </View>
          </> : <Image source={{ uri: item.uri }} style={styles.pastedThumbnail} resizeMode="cover" accessibilityLabel={`Attached image ${index + 1}`} />}
          <IconButton name="close" size={17} label={item.name ? 'Remove ' + item.name : `Remove image ${index + 1}`} disabled={hermes.busy || picking}
            onPress={() => { remove(item.id); setAttachmentError(''); feedback(); }} />
        </View>)}
      </ScrollView>}
      <View style={styles.composerRow}>
        <IconButton name={expanded ? 'close' : 'add'} size={27} label={expanded ? 'Close attachments' : 'Add attachment'}
          disabled={hermes.busy || picking} onPress={() => { feedback(); setExpanded(!expanded); }} />
        {PasteWrapper
          ? <PasteWrapper style={styles.inputWrapper} onPaste={content => {
              if (content.type === 'images') addImages(content.uris);
              else if (content.type === 'unsupported') setAttachmentError('Copy an image before pasting it here.');
            }}>{messageInput}</PasteWrapper>
          : messageInput}
        {chat?.running && !!draft.trim() && !attachments.length &&
          <Pressable disabled={modelDisabled || picking || !Number.isSafeInteger(chat.generation)} accessibilityRole="button"
            style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 6 }} onPress={() => void send()}>
            <Text style={{ fontWeight: '600', color: colors.accent }}>Steer</Text>
          </Pressable>}
        {chat?.running
          ? <IconButton label="Stop response" name="stop" filled disabled={!online || hermes.busy} onPress={() => { feedback(); void hermes.stop(); }} />
          : <IconButton label="Send message" name="arrow-up" filled
            disabled={modelDisabled || picking || (!draft.trim() && !attachments.length)} onPress={() => void send()} />}
      </View>
    </View>
    {showCamera && <PhotoCamera close={() => setShowCamera(false)}
      attach={uri => { setShowCamera(false); addImages([uri]); }} />}
    {pickerMode && <ModelPicker mode={pickerMode} current={model} effort={effort} effortWire={effortWire}
      nextEffort={chat?.nextEffort} speed={speed} profileEffort={hermes.profileEffort} confirmation={chat?.modelConfirmation}
      load={hermes.loadModels} close={() => { setPicker(null); hermes.dismissModelConfirmation(); }}
      choose={async (choice, confirm, capabilities) => {
        if (chat) return hermes.switchModel(choice, confirm);
        setDraftModel(choice);
        const reasoning = modelEfforts(capabilities);
        setDraftEffort(previous => previous && reasoning &&
          (previous === 'none' ? reasoning.canDisable : reasoning.levels.includes(previous)) ? previous : null);
      }}
      chooseEffort={async value => {
        if (chat) return hermes.setEffort(value);
        setDraftEffort(value);
      }}
      chooseSpeed={async value => {
        if (chat) return hermes.setSpeed(value);
        setDraftSpeed(value);
      }} />}
  </>;
}

function AttachmentAction({ name, label, onPress }: { name: IconName; label: string; onPress: () => void }) {
  const colors = useColors();
  return <Pressable accessibilityRole="button" onPress={onPress}
    style={({ pressed }) => [styles.attachmentAction, pressed && { backgroundColor: colors.pressed }]}>
    <Icon name={name} />
    <Text style={{ fontSize: 12, color: colors.text }}>{label}</Text>
  </Pressable>;
}

const styles = StyleSheet.create({
  composer: { width: '100%', paddingHorizontal: 12, paddingBottom: 7, borderTopWidth: StyleSheet.hairlineWidth },
  composerOptions: { flexDirection: 'row', alignItems: 'center' },
  composerRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  attachmentOptions: { flexDirection: 'row', gap: 4, paddingBottom: 8 },
  attachmentAction: { flex: 1, height: 56, alignItems: 'center', justifyContent: 'center', gap: 4, borderRadius: 8 },
  fileInfo: { maxWidth: 150, gap: 3, marginLeft: 5 },
  attachmentError: { fontSize: 13, marginBottom: 6, paddingHorizontal: 5 },
  pastedImages: { gap: 8, paddingBottom: 8 },
  attachment: { minHeight: 55, flexDirection: 'row', alignItems: 'center', padding: 4, borderRadius: 12 },
  pastedThumbnail: { width: 52, height: 48, borderRadius: 8 },
  modelChip: { flexShrink: 1, minHeight: 44, paddingHorizontal: 9, borderRadius: 10,
    flexDirection: 'row', alignItems: 'center', gap: 5 },
  modelText: { flexShrink: 1, fontSize: 13, fontWeight: '600' },
  inputWrapper: { flex: 1 },
  input: { minHeight: 44, maxHeight: 132, fontSize: 16, paddingVertical: 11, paddingHorizontal: 13, borderRadius: 19 },
});
