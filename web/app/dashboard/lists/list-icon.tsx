import { Banknote, Bath, Bed, Beer, Book, Brain, BriefcaseBusiness, Car, Coffee, Crown, Gamepad2, Headphones, Heart, Key, Laptop, LibraryBig, Lightbulb, ListMusic, MessagesSquare, Mic, Microscope, Music, Palette, Plane, Sofa, Star, Tent, TreePine } from "lucide-react";

const icons = {
  "list-music": ListMusic, "library-big": LibraryBig, book: Book, "messages-square": MessagesSquare,
  mic: Mic, music: Music, "briefcase-business": BriefcaseBusiness, banknote: Banknote,
  microscope: Microscope, palette: Palette, brain: Brain, bath: Bath,
  bed: Bed, tent: Tent, sofa: Sofa, car: Car,
  plane: Plane, coffee: Coffee, beer: Beer, "gamepad-2": Gamepad2,
  laptop: Laptop, key: Key, lightbulb: Lightbulb, headphones: Headphones,
  "tree-pine": TreePine, crown: Crown, heart: Heart, star: Star,
};
export const listIcons = Object.keys(icons);
export function ListIcon({ name, size = 20 }: { name?: string | null; size?: number }) {
  const Icon = icons[name as keyof typeof icons] || ListMusic;
  return <Icon size={size} strokeWidth={2} aria-hidden="true" />;
}
