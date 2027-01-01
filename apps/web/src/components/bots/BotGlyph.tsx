import type { Bot, BotIcon } from "@t3tools/contracts/bots";
import {
  BellIcon,
  BookOpenIcon,
  BotIcon as RobotIcon,
  ChartNoAxesColumnIcon,
  GitBranchIcon,
  type LucideIcon,
  PackageIcon,
  SearchIcon,
  ShieldCheckIcon,
  SunIcon,
  WaypointsIcon,
  WrenchIcon,
} from "lucide-react";

export const BOT_ICONS: Record<BotIcon, LucideIcon> = {
  bot: RobotIcon,
  branch: GitBranchIcon,
  package: PackageIcon,
  sun: SunIcon,
  search: SearchIcon,
  bell: BellIcon,
  book: BookOpenIcon,
  wrench: WrenchIcon,
  chart: ChartNoAxesColumnIcon,
  shield: ShieldCheckIcon,
};

export function BotGlyph({
  bot,
  className,
}: {
  readonly bot: Pick<Bot, "icon" | "kind">;
  readonly className?: string;
}) {
  const Icon = bot.kind === "commander" ? WaypointsIcon : BOT_ICONS[bot.icon];
  return <Icon aria-hidden className={className} />;
}
