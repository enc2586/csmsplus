import { Check, ChevronsUpDown } from "lucide-react";
import { useRef, useState } from "react";
import type { DayliteProject } from "../shared/daylite/client.ts";
import type { DayliteProjectsRequest, DayliteProjectsResponse } from "../shared/messages.ts";
import { cn } from "../ui/cn.ts";
import { Button } from "../ui/shadcn/button.tsx";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "../ui/shadcn/command.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/shadcn/popover.tsx";

const INBOX: DayliteProject = { id: "", name: "Inbox" };

export function ProjectPicker({
  id,
  token,
  disabled,
  value,
  onChange,
}: {
  id: string;
  token: string;
  disabled: boolean;
  value: DayliteProject;
  onChange: (project: DayliteProject) => void;
}) {
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<DayliteProjectsResponse | null>(null);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const latest = useRef(0);

  // Loaded on open rather than as the key is typed, so a half-pasted key never hits the API.
  const onOpenChange = (next: boolean) => {
    setOpen(next);
    // An error is asked again, since unlocking the key or granting access can clear it.
    if (!next || (loadedFor === token && !(result && "error" in result))) return;
    setLoadedFor(token);
    setResult(null);
    const request: DayliteProjectsRequest = { action: "dayliteProjects", token };
    // An answer for an older key arriving late must not replace the newer list.
    const asked = ++latest.current;
    void chrome.runtime
      .sendMessage<DayliteProjectsRequest, DayliteProjectsResponse>(request)
      .then((response) => asked === latest.current && setResult(response));
  };

  const projects = result && "projects" in result ? result.projects : [];
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          variant="outline"
          role="combobox"
          aria-expanded={open}
          disabled={disabled}
          className="w-60 justify-between font-normal"
        >
          <span className="truncate">{value.id ? value.name : INBOX.name}</span>
          <ChevronsUpDown className="opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-60 p-0">
        <Command>
          <CommandInput placeholder="프로젝트 검색" />
          <CommandList>
            {result === null && (
              <p className="py-6 text-center text-sm text-muted-foreground">불러오는 중...</p>
            )}
            {result && "error" in result && (
              <p className="px-3 py-2 text-sm text-destructive">{result.error}</p>
            )}
            {result && <CommandEmpty>프로젝트가 없습니다.</CommandEmpty>}
            <CommandGroup>
              {[INBOX, ...projects].map((project) => (
                <CommandItem
                  key={project.id}
                  // cmdk matches on value, and project names may repeat.
                  value={`${project.name} ${project.id}`}
                  onSelect={() => {
                    onChange(project);
                    setOpen(false);
                  }}
                >
                  <Check className={cn(project.id !== value.id && "opacity-0")} />
                  {project.name}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
