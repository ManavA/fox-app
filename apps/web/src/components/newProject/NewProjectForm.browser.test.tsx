import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProjectCreateNewError } from "@t3tools/contracts/project";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { useNewProject } from "~/hooks/useNewProject";
import { type EnvironmentPresentation, useEnvironments } from "~/state/environments";
import { DraftId } from "~/composerDraftStore";
import { act, render } from "../../../test/render";
import { NewProjectForm } from "./NewProjectForm";
import { askForNewProject, finishNewProject, useNewProjectRequest } from "./newProjectStore";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- What the form asks for is the output.
vi.mock("~/hooks/useNewProject", () => ({ useNewProject: vi.fn() }));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Two computers are the input; the fake server is one.
vi.mock("~/state/environments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/environments")>()),
  useEnvironments: vi.fn(),
  usePrimaryEnvironmentId: () => null,
}));

const computer = (id: string, label: string, newProjectsRoot: string, modern = false) =>
  ({
    environmentId: EnvironmentId.make(id),
    label,
    connection: { phase: "connected" },
    serverConfig: {
      newProjectsRoot,
      environment: { capabilities: { projectFolderCreation: modern } },
      settings: { addProjectBaseDirectory: "" },
    },
  }) as unknown as EnvironmentPresentation;

it("closes once the project is made, but never the form of another chat", async () => {
  using cleanup = new DisposableStack();
  cleanup.defer(finishNewProject);
  vi.mocked(useEnvironments).mockReturnValue({
    environments: [computer("desk", "Desk", "/desk/projects")],
  } as unknown as ReturnType<typeof useEnvironments>);
  const made = Promise.withResolvers<boolean>();
  vi.mocked(useNewProject).mockReturnValue((() => made.promise) as never);
  const form = (
    <NewProjectForm
      draftRequest
      preferredEnvironmentId={null}
      onCreated={async () => undefined}
      onBack={() => undefined}
    />
  );
  askForNewProject(DraftId.make("first"), "Bakery");
  await using screen = await render(form);
  await screen.getByRole("button", { name: "Create" }).click();
  askForNewProject(DraftId.make("second"), "Garden");
  await act(async () => made.resolve(true));
  await expect.element(screen.getByRole("button", { name: "Create" })).toBeEnabled();
  expect(useNewProjectRequest.getState().request?.name).toBe("Garden");

  // The project is made, but this window did not hear of it in time.
  await screen.getByRole("button", { name: "Create" }).click();
  await vi.waitFor(() => expect(useNewProjectRequest.getState().request).toBeNull());
});

it("names the computer of the folder and makes the project there", async () => {
  using cleanup = new DisposableStack();
  cleanup.defer(finishNewProject);
  vi.mocked(useEnvironments).mockReturnValue({
    environments: [computer("desk", "Desk", "/desk/projects"), computer("attic", "Attic", "/srv")],
  } as unknown as ReturnType<typeof useEnvironments>);
  const create = vi.fn(async () => undefined);
  vi.mocked(useNewProject).mockReturnValue(create as never);
  await using screen = await render(
    <NewProjectForm
      preferredEnvironmentId={EnvironmentId.make("desk")}
      onCreated={async () => undefined}
      onBack={() => undefined}
    />,
  );
  await expect.element(screen.getByText("in /desk/projects on Desk")).toBeVisible();
  await screen.getByRole("button", { name: "Change" }).click();
  await screen.getByRole("button", { name: "Attic" }).click();
  await screen.getByRole("button", { name: "Done" }).click();
  await expect.element(screen.getByText("in /srv on Attic")).toBeVisible();
  await screen.getByRole("textbox", { name: "Project name" }).fill("Bakery");
  await userEvent.keyboard("{Enter}");
  expect(create).toHaveBeenCalledWith(
    { environmentId: "attic", name: "Bakery", publishTo: null },
    expect.any(Function),
    expect.any(Function),
  );
});

it("creates a literal folder without Git when Git is turned off", async () => {
  vi.mocked(useEnvironments).mockReturnValue({
    environments: [computer("desk", "Desk", "/desk/projects", true)],
  } as unknown as ReturnType<typeof useEnvironments>);
  const create = vi.fn(async () => false);
  vi.mocked(useNewProject).mockReturnValue(create as never);
  await using screen = await render(
    <NewProjectForm
      preferredEnvironmentId={EnvironmentId.make("desk")}
      onCreated={async () => undefined}
      onBack={() => undefined}
    />,
  );
  await screen.getByRole("textbox", { name: "Project name" }).fill("Café notes");
  await screen.getByRole("checkbox", { name: "Set up Git" }).click();
  await screen.getByRole("button", { name: "Create" }).click();
  expect(create).toHaveBeenCalledWith(
    { environmentId: "desk", name: "Café notes", publishTo: null, initializeGit: false },
    expect.any(Function),
    expect.any(Function),
  );
});

it("shows the folder and computer when a folder cannot be created", async () => {
  const id = EnvironmentId.make("desk");
  vi.mocked(useEnvironments).mockReturnValue({
    environments: [computer(id, "Desk", "/desk/projects", true)],
  } as unknown as ReturnType<typeof useEnvironments>);
  vi.mocked(useNewProject).mockReturnValue(async (_input, _open, onError) => {
    onError?.(
      new ProjectCreateNewError({
        reason: "no-permission",
        message: "Permission denied",
        folder: "/desk/projects/Notes",
      }),
    );
    return false;
  });
  await using screen = await render(
    <NewProjectForm
      preferredEnvironmentId={id}
      onlyEnvironment
      initialName="Notes"
      onCreated={async () => undefined}
      onBack={() => undefined}
    />,
  );
  await screen.getByRole("button", { name: "Create" }).click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Fox cannot write to /desk/projects/Notes on Desk.");
  await expect
    .element(screen.getByRole("textbox", { name: "Project name" }))
    .not.toHaveAttribute("aria-invalid", "true");
});
