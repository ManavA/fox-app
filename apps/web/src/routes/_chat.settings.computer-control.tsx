import { createFileRoute } from "@tanstack/react-router";
import { ComputerControlSettingsPanel } from "../components/settings/ComputerControlSettings";

export const Route = createFileRoute("/_chat/settings/computer-control")({
  component: ComputerControlSettingsPanel,
});
