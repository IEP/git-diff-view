import { useState } from "react";
import { ChevronRightIcon, Loader2Icon, WebhookIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { api, useAsync } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { HookFile, RepoSetupResponse } from "@/shared/repoSetup";

/** Header button opening the hooks and config of the repository (the only view into `.git`). */
export function RepoSetupButton() {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button variant="ghost" size="icon" className="size-8" aria-label="Hooks and config" onClick={() => setOpen(true)}>
            <WebhookIcon className="size-4" />
          </Button>
        </TooltipTrigger>
        <TooltipContent>Hooks and config (.git)</TooltipContent>
      </Tooltip>
      <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Hooks and config</DialogTitle>
          <DialogDescription>
            What git runs and how this repository is set up. Read-only; config values that could hold a credential are hidden.
          </DialogDescription>
        </DialogHeader>
        {open && <SetupBody />}
      </DialogContent>
    </Dialog>
  );
}

function SetupBody() {
  // Fetched each time the dialog opens, so it's never stale.
  const setup = useAsync((s) => api.setup(s), []);
  if (setup.status === "loading" || setup.status === "idle") return <Loader2Icon className="text-muted-foreground size-4 animate-spin" />;
  if (setup.status === "error") return <p className="text-destructive text-sm">{setup.error.message}</p>;
  return <SetupView data={setup.data} />;
}

function SetupView({ data }: { data: RepoSetupResponse }) {
  return (
    <div className="-mx-6 min-h-0 space-y-5 overflow-y-auto px-6 text-sm">
      <section>
        <h3 className="mb-1 font-semibold">
          Hooks <span className="text-muted-foreground font-mono text-xs font-normal">{data.hooksDir}</span>
        </h3>
        {data.hooks.length === 0 ? (
          <p className="text-muted-foreground">No hooks installed (sample hooks don't run).</p>
        ) : (
          <div className="divide-y rounded-md border">
            {data.hooks.map((h) => (
              <Hook key={h.name} hook={h} />
            ))}
          </div>
        )}
      </section>

      <section>
        <h3 className="mb-1 font-semibold">
          Config <span className="text-muted-foreground text-xs font-normal">git config --local</span>
        </h3>
        {data.config.length === 0 ? (
          <p className="text-muted-foreground">Nothing set.</p>
        ) : (
          <table className="w-full font-mono text-xs">
            <tbody>
              {data.config.map((e, i) => (
                <tr key={i} className="align-top">
                  <td className="py-0.5 pr-4 break-all">{e.key}</td>
                  <td className={cn("py-0.5 break-all whitespace-pre-wrap", e.hidden && "text-muted-foreground italic")}>
                    {e.hidden ? "hidden" : (e.value ?? "true")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {data.exclude !== null && (
        <section>
          <h3 className="mb-1 font-semibold">
            Excludes <span className="text-muted-foreground font-mono text-xs font-normal">info/exclude</span>
          </h3>
          <pre className="bg-muted overflow-x-auto rounded-md p-2 text-xs">{data.exclude}</pre>
        </section>
      )}
    </div>
  );
}

function Hook({ hook }: { hook: HookFile }) {
  const [open, setOpen] = useState(false);
  const note = hook.binary ? "binary" : hook.tooLarge ? "too large to show" : hook.content === null ? "links outside the repository" : null;
  return (
    <div>
      <button type="button" className="hover:bg-accent flex w-full items-center gap-2 px-2 py-1.5 text-left" onClick={() => setOpen(!open)}>
        <ChevronRightIcon className={cn("size-4 shrink-0 transition-transform", open && "rotate-90")} />
        <span className="font-mono">{hook.name}</span>
        {hook.symlink !== null && <span className="text-muted-foreground truncate font-mono text-xs">→ {hook.symlink}</span>}
        {!hook.executable && note !== "links outside the repository" && (
          <Badge variant="outline" className="ml-auto" title="git skips hooks that aren't executable (chmod +x)">
            not executable
          </Badge>
        )}
      </button>
      {open &&
        (note ? (
          <p className="text-muted-foreground px-8 pb-2 text-xs">{note}</p>
        ) : (
          <pre className="bg-muted mx-2 mb-2 max-h-96 overflow-auto rounded-md p-2 text-xs">{hook.content}</pre>
        ))}
    </div>
  );
}
