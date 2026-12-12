import { feedback } from './haptics';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Modal, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { ModelCapabilities, ModelCatalog, ModelChoice, ModelConfirmation, ModelMutation } from './gateway';
import { capabilitiesFor, effortName, filterModels, modelEfforts, modelVariant, providerMatches } from './modelOptions';
import type { Speed } from './modelOptions';
import { ActionButton, Icon, IconButton, useColors } from './ui';
import { errorText } from './gateway';

type Props = {
  mode: 'model' | 'effort';
  current?: ModelChoice;
  effort?: string | null;
  effortWire?: string | null;
  nextEffort?: string | null;
  profileEffort?: string;
  speed: Speed;
  confirmation?: ModelConfirmation;
  load: () => Promise<ModelCatalog>;
  choose: (choice: ModelChoice, confirm?: string, capabilities?: ModelCapabilities) => Promise<ModelMutation | void>;
  chooseEffort: (effort: string | null) => Promise<ModelMutation | void>;
  chooseSpeed: (speed: Speed) => Promise<ModelMutation | void>;
  close: () => void;
};

export function ModelPicker({
  mode, current, effort, effortWire, nextEffort, profileEffort, speed, confirmation,
  load, choose, chooseEffort, chooseSpeed, close,
}: Props) {
  const colors = useColors();
  const [catalog, setCatalog] = useState<ModelCatalog>();
  const [query, setQuery] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [loadError, setLoadError] = useState('');
  const [pickError, setPickError] = useState('');
  const [saving, setSaving] = useState(false);
  const [pending, setPending] = useState<ModelConfirmation>();
  const request = useRef(load);
  const list = useRef<FlatList>(null);
  request.current = load;

  useEffect(() => {
    let active = true;
    void request.current().then(value => {
      if (active) setCatalog(value);
    }).catch(cause => {
      if (active) setLoadError(errorText(cause));
    });
    return () => { active = false; };
  }, [attempt]);

  async function apply(select: () => Promise<ModelMutation | void>, choice?: ModelChoice) {
    if (saving) return;
    setSaving(true);
    setPickError('');
    try {
      const result = await select();
      if (result?.confirm && choice) {
        setPending({ choice, confirm: result.confirm, message: result.confirm_message || 'Change the model for this conversation?' });
      } else {
        feedback();
        close();
      }
    } catch (cause) {
      setPickError(errorText(cause));
    } finally {
      setSaving(false);
    }
  }

  const currentModel = current?.model || catalog?.model || '';
  const providerName = current?.provider || catalog?.provider || '';
  const currentProvider = catalog?.providers.find(provider => providerMatches(provider, providerName));
  const models = useMemo(() => mode === 'model' && catalog
    ? filterModels(catalog.providers, { model: currentModel, provider: providerName }, query)
    : [], [catalog, currentModel, providerName, mode, query]);

  function pick(choice: ModelChoice, confirm?: string) {
    const provider = catalog?.providers.find(item => providerMatches(item, choice.provider));
    return apply(() => choose(choice, confirm, capabilitiesFor(provider, choice.model)), choice);
  }

  const capabilities = capabilitiesFor(currentProvider, currentModel);
  const reasoning = currentModel ? modelEfforts(capabilities) : undefined;
  const effectiveEffort = effort || profileEffort || 'medium';
  const checked = !reasoning?.levels.includes(effectiveEffort) && effortWire && reasoning?.levels.includes(effortWire)
    ? effortWire : effectiveEffort;
  const fastVariant = modelVariant(currentProvider, currentModel, '-fast');
  const contextVariant = modelVariant(currentProvider, currentModel, '-900k');
  const toggles: { title: string; value: boolean; onChange: (enabled: boolean) => void }[] = [];
  if (reasoning?.canDisable) {
    const thinkingOnLevel = (profileEffort && reasoning.levels.includes(profileEffort) ? profileEffort : undefined) ||
      reasoning.levels.find(level => level === 'medium') || reasoning.levels[0];
    if (thinkingOnLevel || effectiveEffort !== 'none') toggles.push({
      title: 'Thinking', value: effectiveEffort !== 'none',
      onChange: enabled => void apply(() => chooseEffort(enabled ? thinkingOnLevel ?? null : 'none')),
    });
  }
  if (capabilities?.fast) {
    toggles.push({ title: 'Fast', value: speed === 'fast', onChange: enabled => void apply(() => chooseSpeed(enabled ? 'fast' : 'normal')) });
  } else if (fastVariant) {
    toggles.push({
      title: 'Fast', value: fastVariant.enabled,
      onChange: () => void pick(fastVariant.choice),
    });
  } else if (speed !== 'normal') {
    toggles.push({ title: 'Use standard speed', value: false, onChange: () => void apply(() => chooseSpeed('normal')) });
  }
  if (capabilities?.ultrafast) {
    toggles.push({
      title: 'Ultrafast', value: speed === 'ultrafast',
      onChange: enabled => void apply(() => chooseSpeed(enabled ? 'ultrafast' : 'normal')),
    });
  }
  if (contextVariant) {
    toggles.push({
      title: `${Math.round((contextVariant.contextWindow || 900_000) / 1000)}K context`, value: contextVariant.enabled,
      onChange: () => void pick(contextVariant.choice),
    });
  }
  const prompt = pending ?? confirmation;
  function pickModel(item: (typeof models)[number]) {
    if (item.selected) close();
    else void pick({ model: item.model, provider: item.provider.slug });
  }

  return <Modal animationType="slide" presentationStyle="pageSheet" onRequestClose={() => { if (!saving) close(); }}>
    <SafeAreaView style={[styles.root, { backgroundColor: colors.background }]}>
      <View style={styles.header}>
        <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>{mode === 'model' ? 'Model' : 'Reasoning effort'}</Text>
        <IconButton name="close" label={mode === 'model' ? 'Close model picker' : 'Close effort picker'} onPress={close} disabled={saving} />
      </View>
      {prompt ? <View style={styles.feedback}>
        <Text style={[styles.modelName, { color: colors.text }]}>{prompt.choice.model}</Text>
        <Text style={{ color: colors.text }}>{prompt.message}</Text>
        <ActionButton label="Change model" disabled={saving} onPress={() => void pick(prompt.choice, prompt.confirm)} />
        <ActionButton label="Cancel" quiet disabled={saving} onPress={() => {
          if (confirmation) close();
          else {
            setPending(undefined);
            setPickError('');
          }
        }} />
      </View> : loadError ? <View style={styles.feedback}>
        <Text style={{ color: colors.danger }}>{loadError}</Text>
        <ActionButton label="Retry loading models" onPress={() => { setLoadError(''); setAttempt(value => value + 1); }} />
      </View> : !catalog ? <ActivityIndicator color={colors.accent} accessibilityLabel="Loading models" /> :
        mode === 'effort' ? <ScrollView>
          {!!currentModel && <Text style={[styles.currentModel, { color: colors.secondary }]}>{currentModel}</Text>}
          {!!toggles.length && <View style={[styles.options, { borderColor: colors.separator }]}>
            <Text accessibilityRole="header" style={[styles.provider, { color: colors.secondary }]}>Options</Text>
            {toggles.map(toggle => <View style={styles.row} key={toggle.title}>
              <Text style={[styles.modelName, styles.grow, { color: colors.text }]}>{toggle.title}</Text>
              <Switch accessibilityLabel={toggle.title} value={toggle.value} disabled={saving}
                onValueChange={toggle.onChange} trackColor={{ true: colors.accent }} />
            </View>)}
          </View>}
          {!!reasoning && <Text accessibilityRole="header" style={[styles.provider, { color: colors.secondary }]}>Effort</Text>}
          {reasoning ? [null, ...reasoning.levels].map(value => {
            const selected = effort ? value === checked : value === null;
            const queued = nextEffort !== undefined && value === nextEffort;
            return <Pressable key={value ?? 'default'} accessibilityRole="button" accessibilityState={{ selected }}
              disabled={saving} onPress={() => queued || (nextEffort === undefined && (effort || null) === value)
                ? close() : void apply(() => chooseEffort(value))}
              style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.pressed }]}>
              <Text style={[styles.modelName, styles.grow, { color: colors.text }]}>{effortName(value)}</Text>
              {queued && <Text style={{ color: colors.secondary }}>Next turn</Text>}
              {selected && <Icon name="checkmark" size={20} />}
            </Pressable>;
          }) : !toggles.length && <Text style={[styles.feedback, { color: colors.secondary }]}>
            {currentModel ? 'This model has no reasoning effort options.' : 'Choose a model to see its effort options.'}
          </Text>}
        </ScrollView> : <>
        <TextInput accessibilityLabel="Search models and providers" value={query} onChangeText={value => {
          setQuery(value);
          list.current?.scrollToOffset({ offset: 0, animated: false });
        }} placeholder="Search models or providers" returnKeyType="search"
          onSubmitEditing={() => { if (!saving && models[0]) pickModel(models[0]); }}
          placeholderTextColor={colors.secondary} autoCapitalize="none" autoCorrect={false}
          style={[styles.search, { color: colors.text, backgroundColor: colors.grouped }]} />
        <FlatList ref={list} data={models} keyExtractor={item => `${item.provider.slug}/${item.model}`}
          keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
          renderItem={({ item }) => <Pressable accessibilityRole="button" accessibilityLabel={`${item.model}, ${item.provider.name}`}
            accessibilityState={{ selected: item.selected }} disabled={saving} onPress={() => pickModel(item)}
            style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.pressed }]}>
            <Text style={[styles.modelName, styles.grow, { color: colors.text }]}>{item.model}</Text>
            <Text style={[styles.providerName, { color: colors.secondary }]} numberOfLines={2}>{item.provider.name}</Text>
            {item.selected && <Icon name="checkmark" size={20} />}
          </Pressable>}
          ListEmptyComponent={<Text style={[styles.feedback, { color: colors.secondary }]}>
            {query.trim() ? 'No matching models' : 'No available models'}
          </Text>} />
      </>}
      {!!pickError && <Text accessibilityLiveRegion="polite" style={[styles.feedback, { color: colors.danger }]}>{pickError}</Text>}
      {saving && <ActivityIndicator color={colors.accent} accessibilityLabel="Applying model settings" />}
    </SafeAreaView>
  </Modal>;
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: { paddingLeft: 20, paddingRight: 12, minHeight: 54, alignItems: 'center', flexDirection: 'row' },
  title: { flex: 1, fontSize: 20, fontWeight: '700' },
  search: { marginHorizontal: 16, paddingHorizontal: 12, minHeight: 44, borderRadius: 12, fontSize: 16 },
  provider: { paddingHorizontal: 20, paddingTop: 18, paddingBottom: 6, fontSize: 13, fontWeight: '600' },
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, minHeight: 48, gap: 10 },
  modelName: { flexShrink: 1, fontSize: 16 },
  currentModel: { paddingHorizontal: 20, paddingBottom: 6, fontSize: 14 },
  providerName: { fontSize: 13, maxWidth: '38%' },
  grow: { flexGrow: 1 },
  options: { borderBottomWidth: StyleSheet.hairlineWidth, paddingBottom: 8 },
  feedback: { padding: 20, gap: 10 },
});
