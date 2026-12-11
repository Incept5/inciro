export type Side = 'top' | 'right' | 'bottom' | 'left';
export type ShapeKind =
  | 'rect' | 'roundrect' | 'ellipse' | 'diamond' | 'triangle' | 'parallelogram'
  | 'hexagon' | 'star' | 'cylinder' | 'pill' | 'document' | 'arrowRight';
export type Cap = 'none' | 'arrow' | 'triangle' | 'circle' | 'diamond';
export type Route = 'straight' | 'elbow' | 'curved';
export type StrokeStyle = 'solid' | 'dashed' | 'dotted';
export type Align = 'left' | 'center' | 'right';
export type VAlign = 'top' | 'middle' | 'bottom';

interface Base {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  z: number;
  locked?: boolean;
}

export interface TextStyle {
  text: string;
  fontSize: number; // 0 = auto fit
  textColor: string;
  align: Align;
  valign: VAlign;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
}

export interface StickyEl extends Base, TextStyle {
  type: 'sticky';
  color: string;
}
export interface ShapeEl extends Base, TextStyle {
  type: 'shape';
  shape: ShapeKind;
  fill: string;
  stroke: string;
  strokeWidth: number;
  strokeStyle: StrokeStyle;
}
export interface TextEl extends Base, TextStyle {
  type: 'text';
  fill: string;
}
export interface FrameEl extends Base {
  type: 'frame';
  title: string;
  fill: string;
}
export interface PenEl extends Base {
  type: 'pen';
  points: number[]; // flat [x0,y0,x1,y1...] relative to (x,y) at size (w,h)
  stroke: string;
  strokeWidth: number;
  opacity: number;
}
export interface ImageEl extends Base {
  type: 'image';
  src: string;
}
export interface DocEl extends Base {
  type: 'doc';
  html: string; // sanitized rich text (headings, lists, bold...)
  fill: string;
}
/** A web page on the board: a preview card, and a live page for whoever opens it. */
export interface EmbedEl extends Base {
  type: 'embed';
  url: string; // the address someone pasted
  embedUrl: string; // the address that goes in the frame (a YouTube watch link becomes its player link)
  site: string; // example.com
  title: string;
  image: string; // preview picture from the page, or ''
  status: 'checking' | 'yes' | 'no' | 'unknown';
  reason?: string; // why it cannot open on the board
}
export interface End {
  id?: string; // attached element
  side?: Side | 'auto';
  x: number; // used when free (world coords)
  y: number;
}
export interface ConnectorEl extends Base {
  type: 'connector';
  start: End;
  end: End;
  route: Route;
  stroke: string;
  strokeWidth: number;
  strokeStyle: StrokeStyle;
  startCap: Cap;
  endCap: Cap;
  label: string;
  waypoints?: Pt[]; // bend points the line passes through (world coords)
}

export type El = StickyEl | ShapeEl | TextEl | FrameEl | PenEl | ImageEl | ConnectorEl | DocEl | EmbedEl;
export type ElType = El['type'];

export type Tool =
  | 'select' | 'hand' | 'sticky' | 'text' | 'shape' | 'connector' | 'pen' | 'highlighter' | 'eraser' | 'frame' | 'doc';

export interface Camera {
  x: number; // screen = (world - cam) * zoom  ->  world = screen / zoom + cam
  y: number;
  zoom: number;
}

export interface Peer {
  id: string;
  email: string;
  name: string;
  color: string;
  cursor?: { x: number; y: number } | null;
  sel?: string[];
}

export interface User {
  email: string;
  name: string;
  color: string;
  id?: string;
}

export interface BoardMeta {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  createdBy: string;
  updatedBy?: string;
  owner: string; // the only person who can rename, share, archive or delete it
  visibility: 'team' | 'private'; // team: everyone who can sign in. private: the owner and members
  members: string[]; // emails that can open a private board
  archived: boolean; // hidden from the main list; still opens
  count?: number;
  preview?: [number, number, number, number, string][];
}

export interface Rect { x: number; y: number; w: number; h: number }
export interface Pt { x: number; y: number }
