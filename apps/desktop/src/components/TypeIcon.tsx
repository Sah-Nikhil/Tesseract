import {
  Bookmark,
  BookOpen,
  Box,
  Code2,
  FileText,
  FileType2,
  Film,
  FolderKanban,
  Globe,
  Image,
  LayoutDashboard,
  Lightbulb,
  Mic,
  PenLine,
  SquareCheck,
  User,
  type LucideIcon,
} from "lucide-react";

// Single ObjectType → icon map (replaces the six per-screen emoji GLYPH maps).
const ICONS: Record<string, LucideIcon> = {
  note: FileText,
  image: Image,
  pdf: FileType2,
  bookmark: Bookmark,
  canvas_drawing: PenLine,
  voice_memo: Mic,
  video: Film,
  website: Globe,
  task: SquareCheck,
  project: FolderKanban,
  contact: User,
  idea: Lightbulb,
  code_snippet: Code2,
  research_paper: BookOpen,
  custom_canvas: LayoutDashboard, // v0.17, ADR-0020
};

export default function TypeIcon({
  type,
  size = 16,
  color = "var(--muted-foreground)",
}: {
  type: string;
  size?: number;
  color?: string;
}) {
  const Icon = ICONS[type] ?? Box;
  return <Icon size={size} strokeWidth={1.75} style={{ flexShrink: 0, color }} />;
}
