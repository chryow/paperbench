export type ToolId =
  | 'pdf-organize'
  | 'pdf-compress'
  | 'pdf-images'
  | 'image-convert'
  | 'exif-strip';

export interface ReceiptItem {
  id: string;
  filename: string;
  beforeBytes: number;
  afterBytes: number;
  summaryNote?: string;
  badge?: string;
  blob: Blob;
}

export interface ProgressState {
  active: boolean;
  label: string;
  current: number;
  total: number;
}
