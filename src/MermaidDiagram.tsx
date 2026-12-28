import { memo, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Modal, PixelRatio, Pressable, ScrollView, StyleSheet, Text, View, type GestureResponderEvent } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { parse, SvgAst, type JsxAST, type XmlAST } from 'react-native-svg';
import { diagramLabel, diagramScaleLimit, renderDiagram } from './mermaid';
import { contact, fitDiagram, moveDiagram, type Camera, type Contact } from './diagramZoom';
import { dark, IconButton, useColors } from './ui';

type Drawing = { ast: JsxAST; width: number; height: number };

function labels(node: XmlAST): XmlAST {
  node.children = node.children.map(child => typeof child === 'string' ? diagramLabel(child) : labels(child));
  return node;
}

const DrawingView = memo(function DrawingView({ drawing, scale }: { drawing: Drawing; scale: number }) {
  return <SvgAst ast={drawing.ast} override={{
    width: drawing.width * scale, height: drawing.height * scale, style: undefined,
  }} />;
});

function Expanded({ drawing, close }: { drawing: Drawing; close: () => void }) {
  const colors = useColors();
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [position, setPosition] = useState<Camera>();
  const last = useRef<Contact | null>(null);
  const [moving, setMoving] = useState(false);
  const fit = fitDiagram(size, drawing);
  const camera = position ?? fit;
  const raster = diagramScaleLimit(drawing.width, drawing.height, PixelRatio.get(), true);

  function touch(event: GestureResponderEvent, move = false) {
    const next = contact(event.nativeEvent.touches, size);
    const previous = last.current;
    last.current = next;
    if (move && previous && next) {
      setMoving(true);
      setPosition(old => moveDiagram(old ?? fit, size, drawing, previous, next));
    }
  }

  function finish() {
    last.current = null;
    setMoving(false);
  }

  function zoom(factor: number) {
    const center = { x: 0, y: 0, span: 1, count: 2 };
    setPosition(old => moveDiagram(old ?? fit, size, drawing, center, { ...center, span: factor }));
  }

  // Transform a bounded bitmap during gestures. At higher magnifications,
  // redraw just the visible region from the SVG when the fingers lift.
  function detail() {
    const [left, top] = String(drawing.ast.props.viewBox).split(/[ ,]+/).map(Number);
    const w = size.width / camera.scale, h = size.height / camera.scale;
    const x = left + (drawing.width - w) / 2 - camera.x / camera.scale;
    const y = top + (drawing.height - h) / 2 - camera.y / camera.scale;
    const k = Math.min(1, diagramScaleLimit(size.width, size.height, PixelRatio.get(), true));
    return <View style={{ transform: [{ scale: 1 / k }] }}>
      <SvgAst ast={drawing.ast} override={{ width: size.width * k, height: size.height * k,
        viewBox: [x, y, w, h].join(' '), style: undefined }} />
    </View>;
  }
  return <Modal visible animationType="fade" onRequestClose={close}>
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }}>
      <View style={styles.actions}>
        <IconButton name="remove" label="Zoom out" disabled={camera.scale <= fit.scale} onPress={() => zoom(1 / 1.5)} />
        <Pressable accessibilityRole="button" style={styles.button} onPress={() => setPosition(undefined)}>
          <Text style={{ color: colors.accent }}>Fit</Text>
        </Pressable>
        <IconButton name="add" label="Zoom in" disabled={!fit.scale || camera.scale >= 8} onPress={() => zoom(1.5)} />
        <View style={{ flex: 1 }} />
        <IconButton name="close" label="Close diagram" onPress={close} />
      </View>
      <View style={{ flex: 1, overflow: 'hidden' }}
        onLayout={e => { setSize(e.nativeEvent.layout); setPosition(undefined); finish(); }}
        collapsable={false}
        onTouchStart={touch}
        onTouchMove={e => touch(e, true)}
        onTouchEnd={e => {
          if (e.nativeEvent.touches.length) touch(e);
          else finish();
        }}
        onTouchCancel={finish}>
        {fit.scale > 0 && <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.center]}>
          {!moving && camera.scale > raster ? detail() :
            <View style={{ transform: [{ translateX: camera.x }, { translateY: camera.y }, { scale: camera.scale / raster }] }}>
              <DrawingView drawing={drawing} scale={raster} />
            </View>}
        </View>}
      </View>
    </SafeAreaView>
  </Modal>;
}

type Props = { text: string; copy: (text: string) => void; highlight?: string; children: ReactNode };

export function MermaidDiagram({ text, copy, highlight, children }: Props) {
  const colors = useColors();
  const id = useId();
  const [width, setWidth] = useState(0);
  const [drawing, setDrawing] = useState<Drawing | null>();
  const [source, setSource] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const isDark = colors === dark;
  useEffect(() => {
    if (!width) return;
    let active = true;
    renderDiagram(text, isDark, width, 'diagram' + id.replace(/[^a-z0-9]/ig, '')).then(({ svg, width, height }) => {
      if (!active) return;
      const ast = parse(svg, labels);
      setDrawing(ast ? { ast, width, height } : null);
    }).catch(() => { if (active) setDrawing(null); });
    return () => { active = false; };
  }, [text, isDark, width, id]);

  useEffect(() => {
    if (highlight) setSource(text.toLowerCase().includes(highlight.toLowerCase()));
  }, [highlight, text]);
  const showCode = source || drawing === null;
  const scale = drawing ? Math.min(Math.max(0.85, width / drawing.width),
    diagramScaleLimit(drawing.width, drawing.height, PixelRatio.get(), false)) : 1;
  return <View style={[styles.card, { borderColor: colors.separator, backgroundColor: colors.surface }]}>
    <View style={[styles.actions, { backgroundColor: colors.grouped }]}>
      <Text style={{ color: colors.secondary, flex: 1, marginLeft: 8, fontWeight: '600' }}>Mermaid</Text>
      {drawing && <Pressable accessibilityRole="button" style={styles.button} onPress={() => setSource(!source)}>
        <Text style={{ color: colors.accent }}>{source ? 'Diagram' : 'Code'}</Text>
      </Pressable>}
      <IconButton name="copy-outline" size={19} label="Copy Mermaid code" onPress={() => copy(text)} />
      {drawing && <IconButton name="expand-outline" size={19} label="Expand diagram" onPress={() => setExpanded(true)} />}
    </View>
    <View style={{ margin: 10 }} onLayout={e => setWidth(Math.floor(e.nativeEvent.layout.width))}>
      {drawing === null && <Text style={{ color: colors.secondary, marginBottom: 8 }}>Couldn’t display this diagram.</Text>}
      {showCode ? children : drawing
        ? <ScrollView horizontal nestedScrollEnabled contentContainerStyle={styles.center}>
            <Pressable accessibilityRole="button" accessibilityLabel="View full diagram" onPress={() => setExpanded(true)}>
              <DrawingView drawing={drawing} scale={scale} />
            </Pressable>
          </ScrollView>
        : <ActivityIndicator color={colors.accent} style={{ height: 80 }} />}
    </View>
    {drawing && expanded && <Expanded drawing={drawing} close={() => setExpanded(false)} />}
  </View>;
}

const styles = StyleSheet.create({
  card: { borderRadius: 10, borderWidth: 1, overflow: 'hidden' },
  actions: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 5 },
  center: { flexGrow: 1, justifyContent: 'center', alignItems: 'center' },
  button: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
});
