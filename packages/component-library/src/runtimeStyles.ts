import type { CSSProperties } from './styles';

type Style =
  | CSSProperties
  | string
  | false
  | null
  | undefined
  | readonly Style[];

// The existing style prop accepts nested selectors, media queries and numbers
// in pixels. Keep that API for runtime overrides that cannot be Tailwind classes.
const unitlessProperties = new Set(
  'animationIterationCount aspectRatio borderImageOutset borderImageSlice borderImageWidth boxFlex boxFlexGroup boxOrdinalGroup columnCount columns flex flexGrow flexPositive flexShrink flexNegative flexOrder gridArea gridRow gridRowEnd gridRowSpan gridRowStart gridColumn gridColumnEnd gridColumnSpan gridColumnStart fontWeight lineClamp lineHeight opacity order orphans scale tabSize widows zIndex zoom fillOpacity floodOpacity stopOpacity strokeDasharray strokeDashoffset strokeMiterlimit strokeOpacity strokeWidth'.split(
    ' ',
  ),
);

function declarations(style: Style): string {
  if (!style) return '';
  if (typeof style === 'string') return rules.get(style) ?? style;
  if (Array.isArray(style)) return style.map(declarations).join('');

  return Object.entries(style)
    .map(([key, value]) => {
      if (value == null || typeof value === 'boolean') return '';
      const property = key.startsWith('--')
        ? key
        : key
            .replace(/[A-Z]/g, c => '-' + c.toLowerCase())
            .replace(/^ms-/, '-ms-');
      const unprefixed = key.replace(
        /^(Webkit|Moz|ms|O)([A-Z])/,
        (_, _prefix, c: string) => c.toLowerCase(),
      );
      const declaration = (entry: string | number) => {
        const unit =
          typeof entry === 'number' &&
          entry !== 0 &&
          !key.startsWith('--') &&
          !unitlessProperties.has(unprefixed)
            ? 'px'
            : '';
        const value = `${entry}${unit}`;
        // Older supported Safari releases still require prefixed user-select.
        const prefix =
          property === 'user-select' ? `-webkit-user-select:${value};` : '';
        return `${prefix}${property}:${value};`;
      };
      if (
        Array.isArray(value) &&
        value.every(
          item => typeof item === 'string' || typeof item === 'number',
        )
      ) {
        return value.map(declaration).join('');
      }
      if (typeof value === 'object') {
        // A bare pseudo-class/element in a style prop describes the element itself.
        const selector = key.startsWith(':') ? `&${key}` : key;
        return `${selector}{${declarations(value)}}`;
      }
      return typeof value === 'string' || typeof value === 'number'
        ? declaration(value)
        : '';
    })
    .join('');
}

const rules = new Map<string, string>();
const classNames = new Map<string, string>();
let styleElement: HTMLStyleElement | undefined;

export function styleClass(...styles: Style[]) {
  const body = declarations(styles);
  if (!body) return '';
  const previous = classNames.get(body);
  if (previous) return previous;

  const name = `actual-style-${classNames.size}`;
  classNames.set(body, name);
  rules.set(name, body);
  if (typeof document !== 'undefined') {
    if (!styleElement?.isConnected) {
      styleElement = document.createElement('style');
      styleElement.dataset.actualStyle = '';
      document.head.appendChild(styleElement);
    }
    const sheet = styleElement.sheet;
    if (sheet) {
      // The browser parses nested selectors and at-rules directly. Invalid
      // declarations and selectors are ignored without dropping valid siblings.
      sheet.insertRule(`.${name}{${body}}`, sheet.cssRules.length);
    }
  }
  return name;
}

// Merge generated classes in caller order; static classes stay independent.
export function joinStyles(...names: (string | false | null | undefined)[]) {
  const classes = names
    .filter((name): name is string => Boolean(name))
    .flatMap(name => name.split(/\s+/))
    .filter(Boolean);
  const generated = classes.filter(name => rules.has(name));
  if (generated.length < 2) return classes.join(' ');
  return [
    ...classes.filter(name => !rules.has(name)),
    styleClass(generated),
  ].join(' ');
}
