/**
 * The right-click menu on a character: "Invite a friend", "Change to ▸"
 * (the current skin checked), "Remove" and "Settings…". A native popup menu, built
 * with Tauri's menu API each time it opens.
 */
import { CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu } from "@tauri-apps/api/menu";
import { backend } from "./ipc";

export interface DuckMenu {
  /** Usable skins, in menu order. */
  skins: { id: string; name: string }[];
  /** The skin the character wears. */
  skinId: string;
  canAdd: boolean;
  /** Enables "Remove" (false when only the minimum number of characters is out). */
  canRemove: boolean;
  onInvite(): void;
  onChangeTo(skinId: string): void;
  onRemove(): void;
  onSettings(): void;
}

const MAX_LABEL_CHARS = 40;

/**
 * Each menu item's click handler lives as long as the item, so the last
 * menu is kept until the next one opens, which can't drop a pending click.
 */
let previous: { close(): Promise<void> }[] = [];

/** Shows the menu at the cursor; resolves when it has closed. */
export async function showDuckMenu(options: DuckMenu): Promise<void> {
  const stale = previous;
  previous = [];
  await Promise.all(stale.map((resource) => resource.close().catch(() => {})));

  const skins = await Promise.all(
    options.skins.map((skin) =>
      CheckMenuItem.new({
        text: menuLabel(skin.name),
        checked: skin.id === options.skinId,
        action: () => options.onChangeTo(skin.id),
      }),
    ),
  );
  const invite = await MenuItem.new({ text: "Invite a friend", enabled: options.canAdd, action: () => options.onInvite() });
  const changeTo = await Submenu.new({ text: "Change to", items: skins, enabled: skins.length > 0 });
  const remove = await MenuItem.new({ text: "Remove", enabled: options.canRemove, action: () => options.onRemove() });
  const separator = await PredefinedMenuItem.new({ item: "Separator" });
  const settings = await MenuItem.new({ text: "Settings…", action: () => options.onSettings() });
  const menu = await Menu.new({ items: [invite, changeTo, remove, separator, settings] });
  previous = [menu, invite, changeTo, remove, separator, settings, ...skins];

  await backend.saveFocus().catch(() => {});
  try {
    await menu.popup();
  } finally {
    await backend.restoreFocus().catch(() => {});
  }
}

/** Shortens a user-provided name and escapes `&` (a mnemonic marker in menus). */
function menuLabel(name: string): string {
  const chars = [...name.trim()];
  const label = chars.length > MAX_LABEL_CHARS ? `${chars.slice(0, MAX_LABEL_CHARS).join("")}…` : chars.join("");
  return label.replace(/&/g, "&&");
}
