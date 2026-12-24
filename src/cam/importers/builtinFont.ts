import { EndType, FillRule, inflatePaths, JoinType, Path64, Paths64, union } from 'clipper2-ts';
import { Font, Glyph, Path } from 'opentype.js';

type StrokePolyline = Array<[number, number]>;

interface GlyphStrokeDef {
  advance: number;
  strokes: StrokePolyline[];
}

/**
 * Compact geometric stroke skeletons in 1000-unit em-space (cap height ~740, baseline 0).
 * Expanded via Clipper2 into manifold closed outlines (outer + inner holes) for crisp V-carving.
 */
const STROKE_DEFS: Record<string, GlyphStrokeDef> = {
  A: {
    advance: 640,
    strokes: [
      [
        [70, 0],
        [320, 740],
        [570, 0],
      ],
      [
        [165, 250],
        [475, 250],
      ],
    ],
  },
  B: {
    advance: 620,
    strokes: [
      [
        [100, 0],
        [100, 740],
        [380, 740],
        [490, 680],
        [520, 560],
        [480, 440],
        [370, 390],
        [100, 390],
      ],
      [
        [370, 390],
        [505, 330],
        [540, 195],
        [490, 65],
        [370, 0],
        [100, 0],
      ],
    ],
  },
  C: {
    advance: 620,
    strokes: [
      [
        [530, 610],
        [430, 720],
        [270, 740],
        [140, 640],
        [90, 480],
        [90, 260],
        [140, 100],
        [270, 0],
        [430, 20],
        [530, 130],
      ],
    ],
  },
  D: {
    advance: 640,
    strokes: [
      [
        [100, 0],
        [100, 740],
        [320, 740],
        [475, 650],
        [545, 490],
        [545, 250],
        [475, 90],
        [320, 0],
        [100, 0],
      ],
    ],
  },
  E: {
    advance: 560,
    strokes: [
      [
        [480, 740],
        [100, 740],
        [100, 0],
        [480, 0],
      ],
      [
        [100, 385],
        [420, 385],
      ],
    ],
  },
  F: {
    advance: 540,
    strokes: [
      [
        [470, 740],
        [100, 740],
        [100, 0],
      ],
      [
        [100, 385],
        [410, 385],
      ],
    ],
  },
  G: {
    advance: 650,
    strokes: [
      [
        [545, 610],
        [445, 720],
        [285, 740],
        [150, 640],
        [95, 480],
        [95, 260],
        [150, 100],
        [285, 0],
        [455, 25],
        [550, 145],
        [550, 355],
        [350, 355],
      ],
    ],
  },
  H: {
    advance: 640,
    strokes: [
      [
        [100, 0],
        [100, 740],
      ],
      [
        [540, 0],
        [540, 740],
      ],
      [
        [100, 385],
        [540, 385],
      ],
    ],
  },
  I: {
    advance: 340,
    strokes: [
      [
        [170, 0],
        [170, 740],
      ],
      [
        [80, 740],
        [260, 740],
      ],
      [
        [80, 0],
        [260, 0],
      ],
    ],
  },
  J: {
    advance: 500,
    strokes: [
      [
        [410, 740],
        [410, 210],
        [360, 70],
        [250, 0],
        [135, 45],
        [85, 160],
      ],
    ],
  },
  K: {
    advance: 610,
    strokes: [
      [
        [100, 0],
        [100, 740],
      ],
      [
        [515, 740],
        [120, 345],
      ],
      [
        [240, 455],
        [530, 0],
      ],
    ],
  },
  L: {
    advance: 530,
    strokes: [
      [
        [100, 740],
        [100, 0],
        [470, 0],
      ],
    ],
  },
  M: {
    advance: 740,
    strokes: [
      [
        [100, 0],
        [100, 740],
        [370, 220],
        [640, 740],
        [640, 0],
      ],
    ],
  },
  N: {
    advance: 640,
    strokes: [
      [
        [100, 0],
        [100, 740],
        [540, 0],
        [540, 740],
      ],
    ],
  },
  O: {
    advance: 680,
    strokes: [
      [
        [340, 740],
        [500, 680],
        [585, 515],
        [585, 225],
        [500, 60],
        [340, 0],
        [180, 60],
        [95, 225],
        [95, 515],
        [180, 680],
        [340, 740],
      ],
    ],
  },
  P: {
    advance: 600,
    strokes: [
      [
        [100, 0],
        [100, 740],
        [370, 740],
        [490, 670],
        [525, 545],
        [485, 420],
        [370, 360],
        [100, 360],
      ],
    ],
  },
  Q: {
    advance: 680,
    strokes: [
      [
        [340, 740],
        [500, 680],
        [585, 515],
        [585, 225],
        [500, 60],
        [340, 0],
        [180, 60],
        [95, 225],
        [95, 515],
        [180, 680],
        [340, 740],
      ],
      [
        [400, 180],
        [600, -40],
      ],
    ],
  },
  R: {
    advance: 620,
    strokes: [
      [
        [100, 0],
        [100, 740],
        [370, 740],
        [490, 675],
        [525, 550],
        [485, 430],
        [370, 370],
        [100, 370],
      ],
      [
        [340, 370],
        [535, 0],
      ],
    ],
  },
  S: {
    advance: 590,
    strokes: [
      [
        [500, 625],
        [405, 725],
        [265, 740],
        [140, 680],
        [95, 565],
        [145, 445],
        [295, 390],
        [445, 330],
        [510, 210],
        [460, 70],
        [325, 0],
        [170, 25],
        [85, 130],
      ],
    ],
  },
  T: {
    advance: 580,
    strokes: [
      [
        [50, 740],
        [530, 740],
      ],
      [
        [290, 740],
        [290, 0],
      ],
    ],
  },
  U: {
    advance: 640,
    strokes: [
      [
        [100, 740],
        [100, 225],
        [155, 80],
        [320, 0],
        [485, 80],
        [540, 225],
        [540, 740],
      ],
    ],
  },
  V: {
    advance: 620,
    strokes: [
      [
        [70, 740],
        [310, 0],
        [550, 740],
      ],
    ],
  },
  W: {
    advance: 800,
    strokes: [
      [
        [65, 740],
        [215, 0],
        [400, 480],
        [585, 0],
        [735, 740],
      ],
    ],
  },
  X: {
    advance: 610,
    strokes: [
      [
        [85, 740],
        [525, 0],
      ],
      [
        [525, 740],
        [85, 0],
      ],
    ],
  },
  Y: {
    advance: 600,
    strokes: [
      [
        [75, 740],
        [300, 360],
        [525, 740],
      ],
      [
        [300, 360],
        [300, 0],
      ],
    ],
  },
  Z: {
    advance: 580,
    strokes: [
      [
        [85, 740],
        [500, 740],
        [85, 0],
        [500, 0],
      ],
    ],
  },
  '0': {
    advance: 600,
    strokes: [
      [
        [300, 740],
        [445, 670],
        [505, 500],
        [505, 240],
        [445, 70],
        [300, 0],
        [155, 70],
        [95, 240],
        [95, 500],
        [155, 670],
        [300, 740],
      ],
    ],
  },
  '1': {
    advance: 440,
    strokes: [
      [
        [120, 580],
        [255, 740],
        [255, 0],
      ],
      [
        [110, 0],
        [380, 0],
      ],
    ],
  },
  '2': {
    advance: 580,
    strokes: [
      [
        [100, 575],
        [180, 710],
        [310, 740],
        [445, 675],
        [490, 545],
        [430, 400],
        [95, 0],
        [505, 0],
      ],
    ],
  },
  '3': {
    advance: 580,
    strokes: [
      [
        [110, 610],
        [210, 725],
        [340, 740],
        [465, 665],
        [490, 535],
        [420, 415],
        [265, 385],
        [430, 345],
        [505, 210],
        [455, 65],
        [325, 0],
        [185, 20],
        [95, 130],
      ],
    ],
  },
  '4': {
    advance: 600,
    strokes: [
      [
        [425, 0],
        [425, 740],
        [80, 230],
        [530, 230],
      ],
    ],
  },
  '5': {
    advance: 580,
    strokes: [
      [
        [485, 740],
        [135, 740],
        [110, 415],
        [250, 470],
        [410, 435],
        [500, 315],
        [490, 145],
        [390, 30],
        [240, 0],
        [105, 95],
      ],
    ],
  },
  '6': {
    advance: 590,
    strokes: [
      [
        [470, 635],
        [365, 740],
        [220, 705],
        [115, 540],
        [100, 250],
        [165, 60],
        [315, 0],
        [455, 70],
        [495, 225],
        [440, 375],
        [305, 425],
        [165, 365],
        [105, 255],
      ],
    ],
  },
  '7': {
    advance: 560,
    strokes: [
      [
        [80, 740],
        [495, 740],
        [205, 0],
      ],
    ],
  },
  '8': {
    advance: 590,
    strokes: [
      [
        [295, 390],
        [155, 455],
        [120, 585],
        [185, 705],
        [295, 740],
        [405, 705],
        [470, 585],
        [435, 455],
        [295, 390],
        [140, 315],
        [100, 175],
        [165, 45],
        [295, 0],
        [425, 45],
        [490, 175],
        [450, 315],
        [295, 390],
      ],
    ],
  },
  '9': {
    advance: 590,
    strokes: [
      [
        [120, 105],
        [225, 0],
        [370, 35],
        [475, 200],
        [490, 490],
        [425, 680],
        [275, 740],
        [135, 670],
        [95, 515],
        [150, 365],
        [285, 315],
        [425, 375],
        [485, 485],
      ],
    ],
  },
  '-': {
    advance: 400,
    strokes: [
      [
        [90, 360],
        [310, 360],
      ],
    ],
  },
  '.': {
    advance: 240,
    strokes: [
      [
        [115, 35],
        [125, 35],
      ],
    ],
  },
  ',': {
    advance: 260,
    strokes: [
      [
        [140, 70],
        [100, -70],
      ],
    ],
  },
  '!': {
    advance: 260,
    strokes: [
      [
        [130, 740],
        [130, 235],
      ],
      [
        [125, 40],
        [135, 40],
      ],
    ],
  },
  '?': {
    advance: 540,
    strokes: [
      [
        [110, 585],
        [185, 715],
        [310, 740],
        [435, 675],
        [465, 540],
        [395, 420],
        [275, 330],
        [275, 225],
      ],
      [
        [270, 40],
        [280, 40],
      ],
    ],
  },
  '&': {
    advance: 640,
    strokes: [
      [
        [545, 0],
        [170, 440],
        [145, 595],
        [235, 725],
        [355, 725],
        [425, 610],
        [375, 470],
        [125, 260],
        [105, 115],
        [210, 5],
        [360, 25],
        [530, 240],
      ],
    ],
  },
  '/': {
    advance: 440,
    strokes: [
      [
        [90, 0],
        [350, 740],
      ],
    ],
  },
  '+': {
    advance: 520,
    strokes: [
      [
        [90, 370],
        [430, 370],
      ],
      [
        [260, 540],
        [260, 200],
      ],
    ],
  },
  ':': {
    advance: 240,
    strokes: [
      [
        [115, 490],
        [125, 490],
      ],
      [
        [115, 40],
        [125, 40],
      ],
    ],
  },
  "'": {
    advance: 220,
    strokes: [
      [
        [110, 740],
        [110, 550],
      ],
    ],
  },
};

function buildClosedOutlinePath(
  strokes: StrokePolyline[],
  strokeHalfWidth: number,
  scaleXY = 1.0
): Path {
  const expandedList: Paths64 = [];

  for (const stroke of strokes) {
    if (stroke.length < 2) continue;
    const isClosedLoop =
      stroke.length > 3 &&
      Math.hypot(
        stroke[0][0] - stroke[stroke.length - 1][0],
        stroke[0][1] - stroke[stroke.length - 1][1]
      ) < 1e-3;

    const path64: Path64 = (isClosedLoop ? stroke.slice(0, -1) : stroke).map(([x, y]) => ({
      x: Math.round(x * scaleXY),
      y: Math.round(y * scaleXY),
    }));

    const inflated = inflatePaths(
      [path64],
      Math.round(strokeHalfWidth * scaleXY),
      JoinType.Round,
      isClosedLoop ? EndType.Joined : EndType.Round,
      2.5,
      8
    );
    expandedList.push(...inflated);
  }

  const merged = expandedList.length > 0 ? union(expandedList, FillRule.NonZero) : [];
  const otPath = new Path();

  for (const poly of merged) {
    if (poly.length < 3) continue;
    otPath.moveTo(poly[0].x, poly[0].y);
    for (let i = 1; i < poly.length; i++) {
      otPath.lineTo(poly[i].x, poly[i].y);
    }
    otPath.close();
  }

  return otPath;
}

let cachedFont: Font | null = null;

/**
 * Returns a built-in, zero-dependency closed-outline CNC sign `opentype.Font`
 * so users can V-carve and inlay multi-line/arc text immediately before loading
 * a custom `.ttf` or `.otf` font file.
 */
export function getBuiltinCncFont(): Font {
  if (cachedFont) return cachedFont;

  const glyphs: Glyph[] = [
    new Glyph({
      name: '.notdef',
      unicode: 0,
      advanceWidth: 500,
      path: new Path(),
    }),
    new Glyph({
      name: 'space',
      unicode: 32,
      advanceWidth: 340,
      path: new Path(),
    }),
  ];

  const strokeHalfWidth = 46;

  for (const [ch, def] of Object.entries(STROKE_DEFS)) {
    const code = ch.charCodeAt(0);
    glyphs.push(
      new Glyph({
        name: ch,
        unicode: code,
        advanceWidth: def.advance,
        path: buildClosedOutlinePath(def.strokes, strokeHalfWidth, 1.0),
      })
    );

    // Add crisp small-caps lowercase glyphs (78% scale) for A-Z so mixed-case text renders cleanly
    if (code >= 65 && code <= 90) {
      const lower = ch.toLowerCase();
      glyphs.push(
        new Glyph({
          name: lower,
          unicode: lower.charCodeAt(0),
          advanceWidth: Math.round(def.advance * 0.84),
          path: buildClosedOutlinePath(def.strokes, strokeHalfWidth * 1.06, 0.78),
        })
      );
    }
  }

  const built = new Font({
    familyName: 'OpenCarveForge Block',
    styleName: 'Regular',
    unitsPerEm: 1000,
    ascender: 800,
    descender: -200,
    glyphs,
  });
  (built as unknown as { kerningPairs: Record<string, number> }).kerningPairs = {};
  cachedFont = built;

  return cachedFont;
}
