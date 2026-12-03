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
  cancellable?: boolean;
}

export interface HandoffFile {
  id: string;
  file: File;
}

export interface ToolProps {
  handoff?: HandoffFile | null;
  onConsumeHandoff?: () => void;
  onSendToTool?: (target: ToolId, file: File) => void;
}
