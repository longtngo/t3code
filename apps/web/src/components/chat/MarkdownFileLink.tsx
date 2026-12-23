import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { useNativeFileDrag } from "../../useNativeFileDrag";
import { useFileMetadata } from "../../hooks/useFileMetadata";
import { useAssetUrlState } from "../../assets/assetUrls";
import { formatFilePathForClipboard } from "@t3tools/client-runtime/media-actions";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { ContextMenuSource, EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { splitFilePathPosition } from "@t3tools/shared/fileLinks";
import { ChevronDownIcon, FolderIcon } from "lucide-react";
import { memo, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { useGT, useMessages } from "gt-react";

import { contextMenuSourceOf, openContextMenuFromKeyboard } from "../../contextMenuSource";
import { isAbsoluteFilePath } from "../../chatFilePathLinks";
import { basenamePathSegment } from "../../filePathDisplay";
import { readLocalApi } from "../../localApi";
import { cn } from "../../lib/utils";
import {
  shouldOpenMarkdownFileLinkInEditor,
  type MarkdownFileLinkMeta,
} from "../../markdown-links";
import type { markdownFileCopyPaths } from "../../markdownFileHostPath";
import { documentChipKindForFileName } from "../../pierre-icons";
import { ContextChip } from "../ContextChip";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { SharedTooltipTrigger, useSharedTooltip, withSharedTooltip } from "../ui/shared-tooltip";
import { MarkdownLinkContext } from "./ChatMarkdownMedia";
import { FileTagChipContent } from "./FileTagChip";
import {
  hasMarkdownFilePrimaryAction,
  markdownFileCopyMenuItems,
  shouldUseMarkdownFileBrowserPrimaryAction,
} from "./MarkdownFileLink.logic";
import { reportMarkdownActionFailure } from "./markdownActionFailure";
import { WorkspaceEntryTooltip } from "./WorkspaceEntryIcon";
import { focusedClipboard } from "../../threadPopoutStore";
import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";

interface MarkdownFileLinkProps {
  environmentId: EnvironmentId | null;
  href: string;
  targetPath: string;
  iconPath: string;
  isAppBundle?: boolean;
  workspaceRelativePath: string | null;
  panelPath: string | null;
  label: string;
  /** Whether read aloud says this chip's file, rather than passing over it. */
  spoken: boolean;
  copyMarkdown: string;
  theme: "light" | "dark";
  threadRef?: ScopedThreadRef | undefined;
  fileEnvironmentId?: EnvironmentId | undefined;
  /** What the handlers below resolve against; compared by field, not identity. */
  fileLink: MarkdownFileLinkMeta;
  /* The handlers take their target as an argument rather than closing over it. A
     closure per link is a fresh function on every render, and the memo comparator
     compares them, so every chip in a streaming message would re-render on every delta.
     The parent resolves the real host path inside them, at call time. */
  onOpen?:
    | ((fileLink: MarkdownFileLinkMeta) => Promise<AtomCommandResult<unknown, unknown>>)
    | undefined;
  /** `target: "panel"` skips the file dialog a chat link opens in by default. */
  onOpenInPanel: (
    fileLink: MarkdownFileLinkMeta,
    panelPath: string,
    isDirectory: boolean,
    target?: "panel",
  ) => void;
  /** Opens the file in the thread's diff, or null when no turn changed it. */
  resolveOpenInDiff?: ((fileLink: MarkdownFileLinkMeta) => (() => void) | null) | undefined;
  resolveDragPath: (fileLink: MarkdownFileLinkMeta) => Promise<string>;
  resolveCopyPaths: (
    fileLink: MarkdownFileLinkMeta,
  ) => Promise<ReturnType<typeof markdownFileCopyPaths>>;
  openInEditorMenuLabel: string;
  onOpenInBrowser?:
    | ((filePath: string) => Promise<AtomCommandResult<unknown, unknown>>)
    | undefined;
  onOpenMedia?: (() => void) | undefined;
  onReveal?:
    | ((fileLink: MarkdownFileLinkMeta) => Promise<AtomCommandResult<unknown, unknown>>)
    | undefined;
  revealLabel?: string | undefined;
  /** Takes the link, like the other handlers, so its identity holds across stream deltas. */
  onDownload?: ((fileLink: MarkdownFileLinkMeta) => void) | undefined;
  onCopyFile?: ((fileLink: MarkdownFileLinkMeta) => void) | undefined;
  /** A link's own label. When set, it renders as an ordinary text link instead of the chip. */
  children?: ReactNode;
}

const MARKDOWN_FILE_LINK_CLASS_NAME = "chat-markdown-file-link";

export const MarkdownFileLink = memo(function MarkdownFileLink({
  environmentId,
  href,
  targetPath,
  iconPath,
  isAppBundle = false,
  workspaceRelativePath,
  panelPath,
  label,
  spoken,
  copyMarkdown,
  theme,
  threadRef,
  fileEnvironmentId,
  fileLink,
  onOpen,
  onOpenInPanel,
  resolveOpenInDiff,
  openInEditorMenuLabel,
  onOpenInBrowser,
  onOpenMedia,
  onReveal,
  revealLabel,
  onDownload,
  onCopyFile,
  resolveCopyPaths,
  resolveDragPath,
  children,
}: MarkdownFileLinkProps) {
  const m = useMessages();
  const gt = useGT();
  const nativeDrag = useNativeFileDrag(environmentId, () => resolveDragPath(fileLink));
  const isDirectory = useFileMetadata(environmentId, iconPath)?.kind === "directory";
  const handleOpenInEditor = () => {
    if (!onOpen) {
      return;
    }
    void (async () => {
      try {
        const result = await onOpen(fileLink);
        if (result._tag === "Success" || isAtomCommandInterrupted(result)) {
          return;
        }
        reportMarkdownActionFailure(
          { operation: "open-file-in-editor", target: targetPath },
          result.cause,
        );
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Unable to open file`,
            description: error instanceof Error ? error.message : gt`An error occurred.`,
          }),
        );
      } catch (cause) {
        reportMarkdownActionFailure(
          { operation: "open-file-in-editor", target: targetPath },
          cause,
        );
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Unable to open file`,
            description: cause instanceof Error ? cause.message : gt`An error occurred.`,
          }),
        );
      }
    })();
  };

  const handleOpenInFilePreview = (target?: "panel") => {
    if (threadRef && panelPath) {
      onOpenInPanel(fileLink, panelPath, isDirectory, target);
      return;
    }
    if (onOpenMedia) {
      onOpenMedia();
      return;
    }
    handleOpenInEditor();
  };

  const handleOpenInBrowser = () => {
    if (!onOpenInBrowser) {
      return;
    }
    void (async () => {
      try {
        const result = await onOpenInBrowser(iconPath);
        if (result._tag === "Success" || isAtomCommandInterrupted(result)) {
          return;
        }
        reportMarkdownActionFailure(
          { operation: "open-file-in-browser", target: targetPath },
          result.cause,
        );
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Unable to open file in browser`,
            description: error instanceof Error ? error.message : gt`An error occurred.`,
          }),
        );
      } catch (cause) {
        reportMarkdownActionFailure(
          { operation: "open-file-in-browser", target: targetPath },
          cause,
        );
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Unable to open file in browser`,
            description: cause instanceof Error ? cause.message : gt`An error occurred.`,
          }),
        );
      }
    })();
  };

  const handleRevealInFileManager = () => {
    if (!onReveal) {
      return;
    }
    void (async () => {
      try {
        const result = await onReveal(fileLink);
        if (result._tag === "Success" || isAtomCommandInterrupted(result)) {
          return;
        }
        reportMarkdownActionFailure(
          { operation: "reveal-file-in-file-manager", target: targetPath },
          result.cause,
        );
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Unable to reveal file`,
            description: error instanceof Error ? error.message : gt`An error occurred.`,
          }),
        );
      } catch (cause) {
        reportMarkdownActionFailure(
          { operation: "reveal-file-in-file-manager", target: targetPath },
          cause,
        );
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Unable to reveal file`,
            description: cause instanceof Error ? cause.message : gt`An error occurred.`,
          }),
        );
      }
    })();
  };

  const handleCopy = (resolveValue: () => Promise<string>, title: string) => {
    const failureTitle =
      title === "Relative path" ? gt`Failed to copy relative path` : gt`Failed to copy full path`;
    const value = resolveValue().then((text) => formatFilePathForClipboard(text, targetPath));
    // Start the write before workspace lookup finishes so Safari retains the user gesture.
    const write = !focusedClipboard()?.writeText
      ? // Plain http has no async clipboard; the helper falls back to a copy command.
        value.then((text) => writeTextToClipboard(text))
      : typeof focusedClipboard().write === "function" && typeof ClipboardItem !== "undefined"
        ? focusedClipboard().write([
            new ClipboardItem({
              "text/plain": value.then((text) => new Blob([text], { type: "text/plain" })),
            }),
          ])
        : value.then((text) => focusedClipboard().writeText(text));
    void Promise.all([write, value]).catch((error) => {
      reportMarkdownActionFailure(
        { operation: "copy-file-path", target: targetPath, copyTarget: title },
        error,
      );
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: failureTitle,
          description:
            error instanceof Error
              ? (thrownErrorMessage(error, m) ?? error.message)
              : gt`An error occurred.`,
        }),
      );
    });
  };

  const copyPath = (copyId: string, title: string) =>
    handleCopy(
      () =>
        resolveCopyPaths(fileLink).then((paths) =>
          copyId === "copy-relative" ? paths.relativePath : paths.fullPath,
        ),
      title,
    );

  /**
   * The items BOTH of this chip's menus carry, with their conditions and handlers, in
   * one place. The native right-click menu shows exactly this list; the chevron menu
   * prepends its two web-route entries ("View in side panel", "Open in new tab") and
   * then renders the rest. Two hand-kept lists drifted twice; one array cannot.
   */
  const sharedFileMenuItems = [
    ...(onOpenMedia
      ? ([{ id: "preview-media", label: gt`Preview media`, run: onOpenMedia }] as const)
      : []),
    ...(onOpen
      ? ([{ id: "open", label: openInEditorMenuLabel, run: handleOpenInEditor }] as const)
      : []),
    // Gated on the preview runtime and file type, not on shell actions, so this is the
    // one item here that survives on a remote or browser client.
    ...(onOpenInBrowser
      ? ([
          {
            id: "open-in-browser",
            label: gt`Open in integrated browser`,
            run: handleOpenInBrowser,
          },
        ] as const)
      : []),
    // The inline truthiness test is what narrows `revealLabel` to the required string.
    ...(onReveal && revealLabel
      ? ([{ id: "reveal", label: revealLabel, run: handleRevealInFileManager }] as const)
      : []),
    ...(onDownload && !isDirectory
      ? ([
          {
            id: "download",
            label: gt({ context: "verb, saves a file" })`Download`,
            run: () => onDownload(fileLink),
          },
        ] as const)
      : []),
    ...(onCopyFile && !isDirectory
      ? ([{ id: "copy-file", label: gt`Copy file`, run: () => onCopyFile(fileLink) }] as const)
      : []),
    ...markdownFileCopyMenuItems({ targetPath, workspaceRelativePath }, m).map(
      ({ id, label, title }) => ({ id, label, run: () => copyPath(id, title) }),
    ),
  ];

  const showFileContextMenu = async (
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => {
    const api = readLocalApi();
    if (!api) return;

    try {
      const openInDiff = resolveOpenInDiff?.(fileLink) ?? null;
      const menuItems = openInDiff
        ? [
            ...sharedFileMenuItems.filter((item) => item.id === "preview-media"),
            { id: "open-in-diff", label: gt`Open diff`, run: openInDiff },
            ...sharedFileMenuItems.filter((item) => item.id !== "preview-media"),
          ]
        : sharedFileMenuItems;
      const clicked = await api.contextMenu.show(
        menuItems.map(({ id, label }) => ({ id, label })),
        position,
        source,
      );
      menuItems.find((item) => item.id === clicked)?.run();
    } catch (cause) {
      reportMarkdownActionFailure(
        { operation: "show-file-context-menu", target: targetPath },
        cause,
      );
    }
  };

  const basename = basenamePathSegment(targetPath);

  /**
   * Opens the file through the app's `/viewer` route: a real, refreshable URL on this
   * app's own origin, so the tab carries the session cookie. The environment rides
   * along, or the route reads an absolute path off the primary environment instead.
   */
  const handleOpenInNewTab = () => {
    const { path } = splitFilePathPosition(targetPath);
    const encoded = path.split("/").map(encodeURIComponent).join("/");
    const linkEnvironmentId = threadRef?.environmentId ?? fileEnvironmentId;
    const query = linkEnvironmentId ? `?env=${encodeURIComponent(linkEnvironmentId)}` : "";
    window.open(
      `${window.location.origin}/viewer${encoded}${query}`,
      "_blank",
      "noopener,noreferrer",
    );
  };

  const handleContextMenu = (event: ReactMouseEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const position =
      event.clientX === 0 && event.clientY === 0
        ? (() => {
            const bounds = event.currentTarget.getBoundingClientRect();
            return { x: bounds.left, y: bounds.bottom };
          })()
        : { x: event.clientX, y: event.clientY };
    void showFileContextMenu(position, contextMenuSourceOf(event));
  };

  const canOpenInEditor = onOpen !== undefined;
  const canOpenInBrowser = onOpenInBrowser !== undefined;
  const canOpenInPanel = threadRef !== undefined && Boolean(panelPath);
  // The narrow sense: this picks between the integrated browser and the editable panel,
  // and for an .html file outside the workspace the rendered view is the better answer.
  const canOpenInWorkspacePanel = threadRef !== undefined && Boolean(workspaceRelativePath);
  const hasPrimaryAction = hasMarkdownFilePrimaryAction({
    canOpenInEditor,
    canOpenInBrowser,
    canOpenInPanel,
    canOpenMedia: onOpenMedia !== undefined,
  });
  const useBrowserPrimaryAction = shouldUseMarkdownFileBrowserPrimaryAction({
    canOpenInEditor,
    canOpenInBrowser,
    canOpenInPanel: canOpenInWorkspacePanel,
  });
  const chipKind = documentChipKindForFileName(iconPath) ?? "mention";
  const handlePrimaryClick = (event: ReactMouseEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (onOpen && shouldOpenMarkdownFileLinkInEditor(event)) {
      handleOpenInEditor();
      return;
    }
    if (useBrowserPrimaryAction) {
      handleOpenInBrowser();
      return;
    }
    handleOpenInFilePreview();
  };
  const preventMiddleClick = (event: ReactMouseEvent<HTMLElement>) => {
    // Middle-clicking an <a> skips onClick and would open href as a broken app route.
    if (event.button === 1) event.preventDefault();
  };

  const tooltipContent = (
    <WorkspaceEntryTooltip path={iconPath} label={targetPath} environmentId={environmentId} />
  );
  const sharedTooltip = useSharedTooltip({
    render: () => tooltipContent,
    contentKey: `${iconPath}\u0000${targetPath}`,
    variant: "path",
  });
  const chip = hasPrimaryAction ? (
    <ContextChip
      {...nativeDrag}
      kind={chipKind}
      dir="ltr"
      render={<a href={href} />}
      className={MARKDOWN_FILE_LINK_CLASS_NAME}
      data-markdown-copy={copyMarkdown}
      data-spoken-file={spoken ? "" : undefined}
      onClick={handlePrimaryClick}
      onAuxClick={preventMiddleClick}
      onContextMenu={handleContextMenu}
      onKeyDown={openContextMenuFromKeyboard}
    >
      <FileTagChipContent
        icon={
          isAppBundle ? <AppBundleIcon environmentId={environmentId} path={iconPath} /> : undefined
        }
        path={iconPath}
        environmentId={environmentId}
        label={label}
        theme={theme}
      />
    </ContextChip>
  ) : (
    <ContextChip
      {...nativeDrag}
      kind={chipKind}
      dir="ltr"
      render={<button type="button" />}
      aria-label={gt`File options for ${{ label }}`}
      aria-haspopup="menu"
      className={cn(MARKDOWN_FILE_LINK_CLASS_NAME, "select-text")}
      data-markdown-copy={copyMarkdown}
      data-spoken-file={spoken ? "" : undefined}
      onClick={handleContextMenu}
      onContextMenu={handleContextMenu}
      onKeyDown={openContextMenuFromKeyboard}
    >
      <FileTagChipContent
        icon={
          isAppBundle ? <AppBundleIcon environmentId={environmentId} path={iconPath} /> : undefined
        }
        path={iconPath}
        environmentId={environmentId}
        label={label}
        theme={theme}
      />
    </ContextChip>
  );
  const trigger =
    children === undefined ? (
      chip
    ) : (
      // Draggable links stop Chromium's triple-click line selection unless text stays selectable.
      <a
        {...nativeDrag}
        href={href}
        className="select-text"
        aria-haspopup={hasPrimaryAction ? undefined : "menu"}
        data-markdown-copy={copyMarkdown}
        onClick={hasPrimaryAction ? handlePrimaryClick : handleContextMenu}
        onAuxClick={preventMiddleClick}
        onContextMenu={handleContextMenu}
        onKeyDown={openContextMenuFromKeyboard}
      >
        <MarkdownLinkContext value>{children}</MarkdownLinkContext>
      </a>
    );
  const tooltippedChip = sharedTooltip ? (
    withSharedTooltip(trigger, sharedTooltip)
  ) : (
    <SharedTooltipTrigger
      render={trigger}
      label={tooltipContent}
      variant="path"
      className="pointer-events-auto"
    />
  );
  // A link with its own label is plain text: the right-click menu stays, the chevron does not.
  if (children !== undefined) return tooltippedChip;
  const optionsLabel = gt`View options for ${{ basename }}`;
  return (
    // FORK: the chip plus an in-DOM options menu (registry invariant 11). Inline-level, not
    // flex: triple-click selection stops at flex items, so a flex wrapper cut the line at the chip.
    <span className="inline-block max-w-full whitespace-nowrap align-middle">
      {tooltippedChip}
      {/* A visible affordance for the actions the native context menu also offers,
          which on a chip with a primary action otherwise takes an undiscoverable
          right-click (and none at all on touch). */}
      <Menu>
        <SharedTooltipTrigger
          label={optionsLabel}
          render={
            <MenuTrigger
              render={
                <button
                  type="button"
                  className="ml-0.5 inline-block size-4 shrink-0 rounded-sm p-0.5 align-middle leading-3 text-muted-foreground/70 hover:bg-accent/70 hover:text-foreground"
                  aria-label={optionsLabel}
                  onClick={(event) => event.stopPropagation()}
                />
              }
            />
          }
        >
          <ChevronDownIcon className="inline size-3 align-top" />
        </SharedTooltipTrigger>
        <MenuPopup align="end">
          <MenuItem
            onClick={() => handleOpenInFilePreview("panel")}
          >{gt`View in side panel`}</MenuItem>
          {/* Needs a machine to open against, or the tab resolves the path on the
              primary environment. A thread supplies it, and so does
              `fileEnvironmentId` for markdown rendered without one. */}
          {isAbsoluteFilePath(targetPath) && (threadRef ?? fileEnvironmentId) ? (
            <MenuItem onClick={handleOpenInNewTab}>{gt`Open in new tab`}</MenuItem>
          ) : null}
          {sharedFileMenuItems.map((item) => (
            <MenuItem key={item.id} onClick={item.run}>
              {item.label}
            </MenuItem>
          ))}
        </MenuPopup>
      </Menu>
    </span>
  );
}, areMarkdownFileLinkPropsEqual);

function areMarkdownFileLinkPropsEqual(
  previous: Readonly<MarkdownFileLinkProps>,
  next: Readonly<MarkdownFileLinkProps>,
): boolean {
  return (
    previous.href === next.href &&
    previous.targetPath === next.targetPath &&
    previous.iconPath === next.iconPath &&
    previous.environmentId === next.environmentId &&
    previous.workspaceRelativePath === next.workspaceRelativePath &&
    previous.panelPath === next.panelPath &&
    previous.label === next.label &&
    previous.spoken === next.spoken &&
    previous.copyMarkdown === next.copyMarkdown &&
    previous.theme === next.theme &&
    previous.threadRef === next.threadRef &&
    previous.fileEnvironmentId === next.fileEnvironmentId &&
    sameMarkdownFileLink(previous.fileLink, next.fileLink) &&
    previous.isAppBundle === next.isAppBundle &&
    previous.onOpen === next.onOpen &&
    previous.onOpenInPanel === next.onOpenInPanel &&
    previous.resolveOpenInDiff === next.resolveOpenInDiff &&
    previous.openInEditorMenuLabel === next.openInEditorMenuLabel &&
    previous.onOpenInBrowser === next.onOpenInBrowser &&
    previous.onOpenMedia === next.onOpenMedia &&
    previous.onReveal === next.onReveal &&
    previous.resolveCopyPaths === next.resolveCopyPaths &&
    previous.resolveDragPath === next.resolveDragPath &&
    previous.revealLabel === next.revealLabel &&
    previous.onDownload === next.onDownload &&
    previous.onCopyFile === next.onCopyFile &&
    previous.children === next.children
  );
}

function sameMarkdownFileLink(previous: MarkdownFileLinkMeta, next: MarkdownFileLinkMeta): boolean {
  return (
    previous === next ||
    (previous.filePath === next.filePath &&
      previous.workspaceLookupPath === next.workspaceLookupPath &&
      previous.targetPath === next.targetPath &&
      previous.displayPath === next.displayPath &&
      previous.workspaceRelativePath === next.workspaceRelativePath &&
      previous.basename === next.basename &&
      previous.line === next.line &&
      previous.column === next.column)
  );
}

function AppBundleIcon(props: { environmentId: EnvironmentId | null; path: string }) {
  const asset = useAssetUrlState(props.environmentId, {
    _tag: "native-app-icon",
    app: { _tag: "app-path", path: props.path },
  });
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  const url = asset._tag === "Success" && asset.url !== failedUrl ? asset.url : null;
  const loaded = url !== null && loadedUrl === url;
  return (
    <span
      data-app-bundle-icon=""
      aria-hidden="true"
      className="relative me-[0.2em] inline-block size-[1em] align-[calc((1cap-1em)/2)]"
    >
      <FolderIcon className={cn("size-full text-icon-muted", loaded && "invisible")} />
      {url !== null && (
        <img
          src={url}
          alt=""
          className={cn("absolute inset-0 size-full object-contain", !loaded && "invisible")}
          onLoad={() => setLoadedUrl(url)}
          onError={() => setFailedUrl(url)}
        />
      )}
    </span>
  );
}
