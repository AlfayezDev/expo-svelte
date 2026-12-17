/**
 * Compile-time `react-native` named-import tree-shaker for Vite / Rolldown native bundles.
 *
 * `react-native/index.js` is a CommonJS getter bag exporting ~90 components and APIs. A single
 * `import { Platform, View } from "react-native"` from any third-party package forces Rolldown to
 * bundle FlatList, DrawerLayoutAndroid, Animated, Modal, Alert, Share, etc. Rewriting statically
 * known named imports/destructuring directly to React Native's deep subpath modules lets Rolldown
 * bundle only the symbols used without a manual package allowlist.
 */
import { isObjectPropertyNode, parseAstSync, readKeyName, readStringLiteral, walkAst, type AstNode } from "./oxc.ts";

export type RnSymbolTarget = {
  readonly path: string;
  /** `"default"` imports `default`, `"namespace"` imports `* as`, otherwise imports the named export. */
  readonly exportKind: "default" | "namespace" | (string & {});
};

const def = (path: string): RnSymbolTarget => ({ path, exportKind: "default" });
const ns = (path: string): RnSymbolTarget => ({ path, exportKind: "namespace" });
const named = (path: string, exportName: string): RnSymbolTarget => ({ path, exportKind: exportName });

/**
 * Exhaustive map of stable `react-native` public barrel exports -> their underlying deep module.
 * Kept aligned with `react-native/index.js` (RN 0.89). Unknown or dynamic exports fall back to
 * `"react-native"` untouched.
 */
export const RN_SYMBOL_IMPORTS: Readonly<Record<string, RnSymbolTarget>> = {
  // Components
  ActivityIndicator: def("react-native/Libraries/Components/ActivityIndicator/ActivityIndicator"),
  Button: def("react-native/Libraries/Components/Button"),
  EventEmitter: def("react-native/Libraries/vendor/emitter/EventEmitter"),
  FlatList: def("react-native/Libraries/Lists/FlatList"),
  Image: def("react-native/Libraries/Image/Image"),
  ImageBackground: def("react-native/Libraries/Image/ImageBackground"),
  KeyboardAvoidingView: def("react-native/Libraries/Components/Keyboard/KeyboardAvoidingView"),
  Modal: def("react-native/Libraries/Modal/Modal"),
  Pressable: def("react-native/Libraries/Components/Pressable/Pressable"),
  RefreshControl: def("react-native/Libraries/Components/RefreshControl/RefreshControl"),
  SafeAreaView: def("react-native/Libraries/Components/SafeAreaView/SafeAreaView"),
  ScrollView: def("react-native/Libraries/Components/ScrollView/ScrollView"),
  SectionList: def("react-native/Libraries/Lists/SectionList"),
  StatusBar: def("react-native/Libraries/Components/StatusBar/StatusBar"),
  Switch: def("react-native/Libraries/Components/Switch/Switch"),
  Text: def("react-native/Libraries/Text/Text"),
  TextInput: def("react-native/Libraries/Components/TextInput/TextInput"),
  TouchableHighlight: def("react-native/Libraries/Components/Touchable/TouchableHighlight"),
  TouchableNativeFeedback: def("react-native/Libraries/Components/Touchable/TouchableNativeFeedback"),
  TouchableOpacity: def("react-native/Libraries/Components/Touchable/TouchableOpacity"),
  TouchableWithoutFeedback: def("react-native/Libraries/Components/Touchable/TouchableWithoutFeedback"),
  View: def("react-native/Libraries/Components/View/View"),
  VirtualizedList: def("react-native/Libraries/Lists/VirtualizedList"),
  VirtualizedSectionList: def("react-native/Libraries/Lists/VirtualizedSectionList"),
  unstable_NativeText: named("react-native/Libraries/Text/TextNativeComponent", "NativeText"),
  unstable_NativeView: def("react-native/Libraries/Components/View/ViewNativeComponent"),
  unstable_TextAncestorContext: def("react-native/Libraries/Text/TextAncestorContext"),

  // APIs
  AccessibilityInfo: def("react-native/Libraries/Components/AccessibilityInfo/AccessibilityInfo"),
  ActionSheetIOS: def("react-native/Libraries/ActionSheetIOS/ActionSheetIOS"),
  Alert: def("react-native/Libraries/Alert/Alert"),
  Animated: def("react-native/Libraries/Animated/Animated"),
  Appearance: ns("react-native/Libraries/Utilities/Appearance"),
  AppRegistry: named("react-native/Libraries/ReactNative/AppRegistry", "AppRegistry"),
  AppState: def("react-native/Libraries/AppState/AppState"),
  AssetRegistry: named("react-native/src/private/assets/AssetRegistry", "AssetRegistry"),
  BackHandler: def("react-native/Libraries/Utilities/BackHandler"),
  codegenNativeCommands: def("react-native/Libraries/Utilities/codegenNativeCommands"),
  codegenNativeComponent: def("react-native/Libraries/Utilities/codegenNativeComponent"),
  DeviceEventEmitter: def("react-native/Libraries/EventEmitter/RCTDeviceEventEmitter"),
  DeviceInfo: def("react-native/Libraries/Utilities/DeviceInfo"),
  DevSettings: def("react-native/Libraries/Utilities/DevSettings"),
  Dimensions: def("react-native/Libraries/Utilities/Dimensions"),
  DynamicColorIOS: named("react-native/Libraries/StyleSheet/PlatformColorValueTypesIOS", "DynamicColorIOS"),
  Easing: def("react-native/Libraries/Animated/Easing"),
  findNodeHandle: named("react-native/Libraries/ReactNative/RendererProxy", "findNodeHandle"),
  I18nManager: def("react-native/Libraries/ReactNative/I18nManager"),
  Keyboard: def("react-native/Libraries/Components/Keyboard/Keyboard"),
  LayoutAnimation: def("react-native/Libraries/LayoutAnimation/LayoutAnimation"),
  Linking: def("react-native/Libraries/Linking/Linking"),
  LogBox: def("react-native/Libraries/LogBox/LogBox"),
  NativeAppEventEmitter: def("react-native/Libraries/EventEmitter/RCTNativeAppEventEmitter"),
  NativeComponentRegistry: ns("react-native/Libraries/NativeComponent/NativeComponentRegistry"),
  NativeEventEmitter: def("react-native/Libraries/EventEmitter/NativeEventEmitter"),
  NativeModules: def("react-native/Libraries/BatchedBridge/NativeModules"),
  Networking: def("react-native/Libraries/Network/RCTNetworking"),
  PanResponder: def("react-native/Libraries/Interaction/PanResponder"),
  PermissionsAndroid: def("react-native/Libraries/PermissionsAndroid/PermissionsAndroid"),
  PixelRatio: def("react-native/Libraries/Utilities/PixelRatio"),
  Platform: def("react-native/Libraries/Utilities/Platform"),
  PlatformColor: named("react-native/Libraries/StyleSheet/PlatformColorValueTypes", "PlatformColor"),
  processColor: def("react-native/Libraries/StyleSheet/processColor"),
  registerCallableModule: def("react-native/Libraries/Core/registerCallableModule"),
  requireNativeComponent: def("react-native/Libraries/ReactNative/requireNativeComponent"),
  ReactNativeVersion: def("react-native/Libraries/Core/ReactNativeVersion"),
  RootTagContext: named("react-native/Libraries/ReactNative/RootTag", "RootTagContext"),
  Settings: def("react-native/Libraries/Settings/Settings"),
  Share: def("react-native/Libraries/Share/Share"),
  StyleSheet: def("react-native/Libraries/StyleSheet/StyleSheet"),
  Systrace: ns("react-native/Libraries/Performance/Systrace"),
  ToastAndroid: def("react-native/Libraries/Components/ToastAndroid/ToastAndroid"),
  TurboModuleRegistry: ns("react-native/Libraries/TurboModule/TurboModuleRegistry"),
  UIManager: def("react-native/Libraries/ReactNative/UIManager"),
  useAnimatedColor: def("react-native/Libraries/Animated/useAnimatedColor"),
  useAnimatedValue: def("react-native/Libraries/Animated/useAnimatedValue"),
  useAnimatedValueXY: def("react-native/Libraries/Animated/useAnimatedValueXY"),
  useAppState: def("react-native/Libraries/AppState/useAppState"),
  useColorScheme: def("react-native/Libraries/Utilities/useColorScheme"),
  usePressability: def("react-native/Libraries/Pressability/usePressability"),
  useWindowDimensions: def("react-native/Libraries/Utilities/useWindowDimensions"),
  Vibration: def("react-native/Libraries/Vibration/Vibration"),
};

type Replacement = { start: number; end: number; text: string };

function esmImportLine(local: string, target: RnSymbolTarget): string {
  const path = JSON.stringify(target.path);
  if (target.exportKind === "default") return `import ${local} from ${path};`;
  if (target.exportKind === "namespace") return `import * as ${local} from ${path};`;
  return target.exportKind === local
    ? `import { ${local} } from ${path};`
    : `import { ${target.exportKind} as ${local} } from ${path};`;
}

function esmReexportLine(exported: string, target: RnSymbolTarget): string {
  const path = JSON.stringify(target.path);
  if (target.exportKind === "default") return `export { default as ${exported} } from ${path};`;
  if (target.exportKind === "namespace") return `export * as ${exported} from ${path};`;
  return target.exportKind === exported
    ? `export { ${exported} } from ${path};`
    : `export { ${target.exportKind} as ${exported} } from ${path};`;
}

function cjsRequireExpr(target: RnSymbolTarget): string {
  const req = `require(${JSON.stringify(target.path)})`;
  if (target.exportKind === "namespace") return req;
  if (target.exportKind === "default") {
    return `((__m) => (__m && typeof __m === "object" && "default" in __m ? __m.default : __m))(${req})`;
  }
  return `${req}.${target.exportKind}`;
}

function rewriteImportDecl(stmt: AstNode): Replacement | null {
  const source = readStringLiteral(stmt.source as AstNode | undefined);
  const specifiers = Array.isArray(stmt.specifiers) ? (stmt.specifiers as AstNode[]) : [];
  if (source !== "react-native" || stmt.importKind === "type" || specifiers.length === 0) return null;
  if (stmt.start == null || stmt.end == null) return null;
  const lines: string[] = [];
  for (const spec of specifiers) {
    if (spec.type !== "ImportSpecifier") return null; // default or namespace import stays on full barrel
    if (spec.importKind === "type") continue;
    const importedName = readKeyName(spec.imported as AstNode | undefined);
    const local = spec.local as AstNode | undefined;
    if (!importedName || !local || typeof local.name !== "string") return null;
    const target = RN_SYMBOL_IMPORTS[importedName];
    if (!target) return null;
    lines.push(esmImportLine(local.name, target));
  }
  if (lines.length === 0) return null;
  return { start: stmt.start, end: stmt.end, text: lines.join("\n") };
}

function rewriteExportDecl(stmt: AstNode): Replacement | null {
  const source = readStringLiteral(stmt.source as AstNode | undefined);
  const specifiers = Array.isArray(stmt.specifiers) ? (stmt.specifiers as AstNode[]) : [];
  if (source !== "react-native" || stmt.exportKind === "type" || specifiers.length === 0) return null;
  if (stmt.start == null || stmt.end == null) return null;
  const lines: string[] = [];
  for (const spec of specifiers) {
    if (spec.type !== "ExportSpecifier") return null;
    if (spec.exportKind === "type") continue;
    const importedName = readKeyName(spec.local as AstNode | undefined);
    const exportedName = readKeyName(spec.exported as AstNode | undefined);
    if (!importedName || !exportedName) return null;
    const target = RN_SYMBOL_IMPORTS[importedName];
    if (!target) return null;
    lines.push(esmReexportLine(exportedName, target));
  }
  if (lines.length === 0) return null;
  return { start: stmt.start, end: stmt.end, text: lines.join("\n") };
}

function rewriteCjsDestructure(stmt: AstNode): Replacement | null {
  const declarations = Array.isArray(stmt.declarations) ? (stmt.declarations as AstNode[]) : [];
  if (declarations.length !== 1 || stmt.start == null || stmt.end == null) return null;
  const decl = declarations[0];
  const id = decl.id as AstNode | undefined;
  const init = decl.init as AstNode | undefined;
  if (!id || id.type !== "ObjectPattern" || !init || init.type !== "CallExpression") return null;
  const callee = init.callee as AstNode | undefined;
  const args = Array.isArray(init.arguments) ? (init.arguments as AstNode[]) : [];
  if (!callee || callee.type !== "Identifier" || callee.name !== "require" || args.length !== 1) return null;
  if (readStringLiteral(args[0]) !== "react-native") return null;
  const properties = Array.isArray(id.properties) ? (id.properties as AstNode[]) : [];
  if (properties.length === 0) return null;

  const lines: string[] = [];
  for (const prop of properties) {
    if (!isObjectPropertyNode(prop) || prop.computed) return null;
    const keyName = readKeyName(prop.key as AstNode | undefined);
    const value = prop.value as AstNode | undefined;
    if (!keyName || !value || value.type !== "Identifier" || typeof value.name !== "string") return null;
    const target = RN_SYMBOL_IMPORTS[keyName];
    if (!target) return null;
    lines.push(`${String(stmt.kind)} ${value.name} = ${cjsRequireExpr(target)};`);
  }
  return { start: stmt.start, end: stmt.end, text: lines.join("\n") };
}

function rewriteMemberRequire(expr: AstNode): Replacement | null {
  const property = expr.property as AstNode | undefined;
  const object = expr.object as AstNode | undefined;
  if (expr.computed || !property || property.type !== "Identifier" || typeof property.name !== "string") return null;
  if (!object || object.type !== "CallExpression" || expr.start == null || expr.end == null) return null;
  const callee = object.callee as AstNode | undefined;
  const args = Array.isArray(object.arguments) ? (object.arguments as AstNode[]) : [];
  if (!callee || callee.type !== "Identifier" || callee.name !== "require" || args.length !== 1) return null;
  if (readStringLiteral(args[0]) !== "react-native") return null;
  const target = RN_SYMBOL_IMPORTS[property.name];
  if (!target) return null;
  return { start: expr.start, end: expr.end, text: cjsRequireExpr(target) };
}

/**
 * Rewrites named ESM imports, ESM re-exports, CJS destructuring (`const { X } = require("react-native")`),
 * and inline CJS property reads (`require("react-native").View`) into direct RN subpath imports so Rolldown
 * tree-shakes unused React Native components and APIs (even inside nested functions or `try` blocks).
 *
 * Returns `null` when nothing changed (fast path: returns immediately if `"react-native"` is absent).
 */
export function rewriteReactNativeImports(code: string, id: string): string | null {
  if (!code.includes("react-native")) return null;
  const parsed = parseAstSync(code, id, {
    sourceType: "unambiguous",
    allowReturnOutsideFunction: true,
  });
  if (!parsed) return null;

  const replacements: Replacement[] = [];
  walkAst(parsed.program, (node) => {
    if (node.type === "ImportDeclaration") {
      const rep = rewriteImportDecl(node);
      if (rep) replacements.push(rep);
    } else if (node.type === "ExportNamedDeclaration") {
      const rep = rewriteExportDecl(node);
      if (rep) replacements.push(rep);
    } else if (node.type === "VariableDeclaration") {
      const rep = rewriteCjsDestructure(node);
      if (rep) replacements.push(rep);
    } else if (node.type === "MemberExpression") {
      const rep = rewriteMemberRequire(node);
      if (rep) replacements.push(rep);
    }
  });
  if (replacements.length === 0) return null;

  // Sort back-to-front and drop any overlapping inner spans defensively.
  replacements.sort((a, b) => b.start - a.start || b.end - a.end);
  let out = code;
  let lastStart = Number.POSITIVE_INFINITY;
  for (const rep of replacements) {
    if (rep.end > lastStart) continue;
    out = out.slice(0, rep.start) + rep.text + out.slice(rep.end);
    lastStart = rep.start;
  }
  return out;
}
