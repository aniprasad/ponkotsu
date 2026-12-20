//! Tray icon and menu.
//!
//! ```text
//! Add ▸                  each valid skin, ─, Surprise me
//! Remove ▸               each character that is out ("Ice Pack 1", "Ice Pack 2"...)
//! Change everyone to ▸   each skin (checked if everyone uses it), ─, Reload skins
//! ─
//! Taskbar Toss / End Taskbar Toss
//! Crown Tag / End Crown Tag
//! Penalty Shootout / End Penalty Shootout
//! Pause / Resume
//! Settings…
//! Open skins folder
//! ─
//! Quit Ponkotsu
//! ```
//!
//! Menu clicks become `tray-action` events for the frontend (except
//! "Settings…", "Open skins folder" and "Quit", handled here). The frontend
//! owns the real state and reports it back with [`set_tray_state`]: the
//! characters that are out, the skins, the active game, whether it's paused and whether
//! characters can be added or removed. The submenus are rebuilt only when
//! their contents change.

use std::{collections::HashMap, sync::Mutex};

use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, Emitter, Manager, Wry,
    menu::{CheckMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu},
    tray::TrayIconBuilder,
};

use crate::{settings_window, skins};

/// Event emitted to the frontend for tray menu clicks. Payload: [`TrayAction`].
pub const TRAY_ACTION_EVENT: &str = "tray-action";

const TRAY_ID: &str = "ponkotsu";
const MAX_LABEL_CHARS: usize = 40;

mod item {
    pub const ADD: &str = "add";
    pub const REMOVE: &str = "remove";
    pub const CHANGE_ALL: &str = "change-all";
    pub const SURPRISE: &str = "add-surprise";
    pub const PAUSE: &str = "pause";
    pub const TOSS: &str = "taskbar-toss";
    pub const CROWN_TAG: &str = "crown-tag";
    pub const PENALTY: &str = "penalty";
    pub const RELOAD_SKINS: &str = "reload-skins";
    pub const SETTINGS: &str = "settings";
    pub const OPEN_SKINS_FOLDER: &str = "open-skins-folder";
    pub const QUIT: &str = "quit";
    /// "Add" entries; followed by the skin id.
    pub const ADD_PREFIX: &str = "add:";
    /// "Remove" entries; followed by the character's id.
    pub const REMOVE_PREFIX: &str = "remove:";
    /// "Change everyone to" entries; followed by the skin id.
    pub const CHANGE_ALL_PREFIX: &str = "change-all:";
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Game {
    Toss,
    CrownTag,
    Penalty,
}

/// Payload of the `tray-action` event.
#[derive(Serialize, Clone, Debug)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum TrayAction {
    /// `None` means "Surprise me".
    AddDuck {
        #[serde(rename = "skinId")]
        skin_id: Option<String>,
    },
    RemoveDuck {
        #[serde(rename = "duckId")]
        duck_id: u64,
    },
    SetAllSkins {
        #[serde(rename = "skinId")]
        skin_id: String,
    },
    SetPaused {
        paused: bool,
    },
    ToggleGame {
        game: Game,
    },
    ReloadSkins,
}

/// What the frontend reports through [`set_tray_state`].
#[derive(Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TrayState {
    /// The characters that are out, in order.
    pub ducks: Vec<TrayDuck>,
    pub paused: bool,
    pub game: Option<Game>,
    /// Enables the "Add" submenu.
    pub can_add: bool,
    /// Enables the "Remove" submenu.
    pub can_remove: bool,
    /// Every skin, in menu order. Skins with an `error` are listed but disabled.
    #[serde(default)]
    pub skins: Vec<TraySkin>,
}

/// A character that is out.
#[derive(Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TrayDuck {
    pub id: u64,
    pub skin_id: String,
    pub name: String,
}

/// A skin, as listed in the menus.
#[derive(Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TraySkin {
    pub id: String,
    pub name: String,
    /// Set for skins that failed to load.
    #[serde(default)]
    pub error: Option<String>,
}

struct TrayMenu {
    add: Submenu<Wry>,
    remove: Submenu<Wry>,
    change_all: Submenu<Wry>,
    toss: MenuItem<Wry>,
    crown_tag: MenuItem<Wry>,
    penalty: MenuItem<Wry>,
    pause: MenuItem<Wry>,
    inner: Mutex<TrayMenuInner>,
}

#[derive(Default)]
struct TrayMenuInner {
    state: TrayState,
    /// The checkable "Change everyone to" entries, by skin id.
    change_checks: Vec<(String, CheckMenuItem<Wry>)>,
}

pub fn setup(app: &AppHandle) -> tauri::Result<()> {
    let add = Submenu::with_id(app, item::ADD, "Add", false)?;
    let remove = Submenu::with_id(app, item::REMOVE, "Remove", false)?;
    let change_all = Submenu::with_id(app, item::CHANGE_ALL, "Change everyone to", true)?;
    let toss = MenuItem::with_id(app, item::TOSS, "Taskbar Toss", false, None::<&str>)?;
    let crown_tag = MenuItem::with_id(app, item::CROWN_TAG, "Crown Tag", false, None::<&str>)?;
    let penalty = MenuItem::with_id(app, item::PENALTY, "Penalty Shootout", false, None::<&str>)?;
    let pause = MenuItem::with_id(app, item::PAUSE, "Pause", true, None::<&str>)?;
    let settings = MenuItem::with_id(app, item::SETTINGS, "Settings…", true, None::<&str>)?;
    let open_folder = MenuItem::with_id(
        app,
        item::OPEN_SKINS_FOLDER,
        "Open skins folder",
        true,
        None::<&str>,
    )?;
    let quit = MenuItem::with_id(app, item::QUIT, "Quit Ponkotsu", true, None::<&str>)?;

    let menu = Menu::with_items(
        app,
        &[
            &add,
            &remove,
            &change_all,
            &PredefinedMenuItem::separator(app)?,
            &toss,
            &crown_tag,
            &penalty,
            &pause,
            &settings,
            &open_folder,
            &PredefinedMenuItem::separator(app)?,
            &quit,
        ],
    )?;

    let tray_menu = TrayMenu {
        add,
        remove,
        change_all,
        toss,
        crown_tag,
        penalty,
        pause,
        inner: Mutex::new(TrayMenuInner::default()),
    };
    // Placeholders until the frontend reports its state.
    tray_menu.rebuild_add(app, &[])?;
    tray_menu.rebuild_remove(app, &[])?;
    tray_menu.rebuild_change_all(app, &[])?;
    app.manage(tray_menu);

    TrayIconBuilder::with_id(TRAY_ID)
        .icon(tauri::include_image!("./icons/tray.png"))
        .tooltip("Ponkotsu")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(on_menu_event)
        .build(app)?;
    Ok(())
}

/// Handles every menu event in the app. Ids that aren't the tray's (such as
/// the right-click menu's, created by the frontend) are ignored.
fn on_menu_event(app: &AppHandle, event: MenuEvent) {
    let tray_menu = app.state::<TrayMenu>();
    let action = match event.id().as_ref() {
        item::SURPRISE => TrayAction::AddDuck { skin_id: None },
        item::TOSS => TrayAction::ToggleGame { game: Game::Toss },
        item::CROWN_TAG => TrayAction::ToggleGame {
            game: Game::CrownTag,
        },
        item::PENALTY => TrayAction::ToggleGame {
            game: Game::Penalty,
        },
        item::PAUSE => TrayAction::SetPaused {
            paused: !tray_menu.inner.lock().unwrap().state.paused,
        },
        item::RELOAD_SKINS => TrayAction::ReloadSkins,
        item::SETTINGS => {
            settings_window::open_soon(app);
            return;
        }
        item::OPEN_SKINS_FOLDER => {
            if let Err(err) = skins::open_user_skins_folder(app) {
                eprintln!("ponkotsu: {err}");
            }
            return;
        }
        item::QUIT => {
            app.exit(0);
            return;
        }
        other => {
            if let Some(skin_id) = other.strip_prefix(item::ADD_PREFIX) {
                TrayAction::AddDuck {
                    skin_id: Some(skin_id.to_owned()),
                }
            } else if let Some(duck_id) = other.strip_prefix(item::REMOVE_PREFIX) {
                let Ok(duck_id) = duck_id.parse() else {
                    return;
                };
                TrayAction::RemoveDuck { duck_id }
            } else if let Some(skin_id) = other.strip_prefix(item::CHANGE_ALL_PREFIX) {
                // Check items toggle themselves when clicked: show the choice
                // right away; the frontend confirms it via `set_tray_state`.
                tray_menu.check_change_all(Some(skin_id));
                TrayAction::SetAllSkins {
                    skin_id: skin_id.to_owned(),
                }
            } else {
                return;
            }
        }
    };
    if let Err(err) = app.emit(TRAY_ACTION_EVENT, action) {
        eprintln!("ponkotsu: failed to emit {TRAY_ACTION_EVENT}: {err}");
    }
}

impl TrayMenu {
    fn apply(&self, app: &AppHandle, state: TrayState) -> tauri::Result<()> {
        let mut inner = self.inner.lock().unwrap();
        if inner.state.skins != state.skins {
            self.rebuild_add(app, &state.skins)?;
            inner.change_checks = self.rebuild_change_all(app, &state.skins)?;
        }
        if inner.state.ducks != state.ducks {
            self.rebuild_remove(app, &state.ducks)?;
        }
        self.add.set_enabled(state.can_add)?;
        self.remove.set_enabled(state.can_remove)?;
        let can_play = !state.paused && !state.ducks.is_empty();
        for (menu, game, name) in [
            (&self.toss, Game::Toss, "Taskbar Toss"),
            (&self.crown_tag, Game::CrownTag, "Crown Tag"),
            (&self.penalty, Game::Penalty, "Penalty Shootout"),
        ] {
            let active = state.game == Some(game);
            menu.set_enabled(active || can_play)?;
            if active {
                menu.set_text(format!("End {name}"))?;
            } else {
                menu.set_text(name)?;
            }
        }
        self.pause
            .set_text(if state.paused { "Resume" } else { "Pause" })?;
        let everyone = common_skin(&state.ducks);
        for (id, check) in &inner.change_checks {
            check.set_checked(everyone == Some(id.as_str()))?;
        }
        if let Some(tray) = app.tray_by_id(TRAY_ID) {
            let out = match state.ducks.len() {
                1 => "1 character".to_owned(),
                n => format!("{n} characters"),
            };
            let paused = if state.paused { ", paused" } else { "" };
            tray.set_tooltip(Some(format!("Ponkotsu ({out}{paused})")))?;
        }
        inner.state = state;
        Ok(())
    }

    fn check_change_all(&self, skin_id: Option<&str>) {
        let inner = self.inner.lock().unwrap();
        for (id, check) in &inner.change_checks {
            let _ = check.set_checked(skin_id == Some(id.as_str()));
        }
    }

    /// "Add": each usable skin, then "Surprise me".
    fn rebuild_add(&self, app: &AppHandle, skins: &[TraySkin]) -> tauri::Result<()> {
        clear(&self.add)?;
        let mut any = false;
        for skin in skins.iter().filter(|skin| skin.error.is_none()) {
            let entry = MenuItem::with_id(
                app,
                format!("{}{}", item::ADD_PREFIX, skin.id),
                menu_label(&skin.name),
                true,
                None::<&str>,
            )?;
            self.add.append(&entry)?;
            any = true;
        }
        if !any {
            let none = MenuItem::with_id(app, "add-none", "No skins found", false, None::<&str>)?;
            self.add.append(&none)?;
        }
        self.add.append(&PredefinedMenuItem::separator(app)?)?;
        let surprise = MenuItem::with_id(app, item::SURPRISE, "Surprise me", any, None::<&str>)?;
        self.add.append(&surprise)?;
        Ok(())
    }

    /// "Remove": each character that is out; same-named ones are numbered.
    fn rebuild_remove(&self, app: &AppHandle, ducks: &[TrayDuck]) -> tauri::Result<()> {
        clear(&self.remove)?;
        if ducks.is_empty() {
            let none = MenuItem::with_id(app, "remove-none", "Nobody is out", false, None::<&str>)?;
            self.remove.append(&none)?;
        }
        for (duck, label) in ducks.iter().zip(duck_labels(ducks)) {
            let entry = MenuItem::with_id(
                app,
                format!("{}{}", item::REMOVE_PREFIX, duck.id),
                label,
                true,
                None::<&str>,
            )?;
            self.remove.append(&entry)?;
        }
        Ok(())
    }

    /// "Change everyone to": each skin (invalid ones disabled), then "Reload
    /// skins". Returns the checkable entries.
    fn rebuild_change_all(
        &self,
        app: &AppHandle,
        skins: &[TraySkin],
    ) -> tauri::Result<Vec<(String, CheckMenuItem<Wry>)>> {
        clear(&self.change_all)?;
        let mut checks = Vec::new();
        if skins.is_empty() {
            let none = MenuItem::with_id(
                app,
                "change-all-none",
                "No skins found",
                false,
                None::<&str>,
            )?;
            self.change_all.append(&none)?;
        }
        for skin in skins {
            let label = menu_label(&skin.name);
            if skin.error.is_some() {
                let broken = MenuItem::with_id(
                    app,
                    format!("invalid:{}", skin.id),
                    format!("{label} (invalid)"),
                    false,
                    None::<&str>,
                )?;
                self.change_all.append(&broken)?;
            } else {
                let check = CheckMenuItem::with_id(
                    app,
                    format!("{}{}", item::CHANGE_ALL_PREFIX, skin.id),
                    label,
                    true,
                    false,
                    None::<&str>,
                )?;
                self.change_all.append(&check)?;
                checks.push((skin.id.clone(), check));
            }
        }
        self.change_all
            .append(&PredefinedMenuItem::separator(app)?)?;
        let reload =
            MenuItem::with_id(app, item::RELOAD_SKINS, "Reload skins", true, None::<&str>)?;
        self.change_all.append(&reload)?;
        Ok(checks)
    }
}

fn clear(submenu: &Submenu<Wry>) -> tauri::Result<()> {
    while submenu.remove_at(0)?.is_some() {}
    Ok(())
}

/// The skin every character uses, if they all use the same one.
fn common_skin(ducks: &[TrayDuck]) -> Option<&str> {
    let first = ducks.first()?.skin_id.as_str();
    ducks
        .iter()
        .all(|duck| duck.skin_id == first)
        .then_some(first)
}

/// Menu labels for the characters: their names, numbered when several share one.
fn duck_labels(ducks: &[TrayDuck]) -> Vec<String> {
    let mut totals: HashMap<&str, usize> = HashMap::new();
    for duck in ducks {
        *totals.entry(duck.name.as_str()).or_default() += 1;
    }
    let mut seen: HashMap<&str, usize> = HashMap::new();
    ducks
        .iter()
        .map(|duck| {
            let label = menu_label(&duck.name);
            if totals[duck.name.as_str()] > 1 {
                let n = seen.entry(duck.name.as_str()).or_default();
                *n += 1;
                format!("{label} {n}")
            } else {
                label
            }
        })
        .collect()
}

/// Shortens a user-provided name and escapes `&` (a mnemonic marker in menus).
fn menu_label(name: &str) -> String {
    let mut label: String = name.trim().chars().take(MAX_LABEL_CHARS).collect();
    if name.trim().chars().count() > MAX_LABEL_CHARS {
        label.push('…');
    }
    label.replace('&', "&&")
}

/// Updates the tray menu to match the frontend's state.
#[tauri::command]
pub fn set_tray_state(app: AppHandle, state: TrayState) -> Result<(), String> {
    app.state::<TrayMenu>()
        .apply(&app, state)
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn duck(id: u64, skin_id: &str, name: &str) -> TrayDuck {
        TrayDuck {
            id,
            skin_id: skin_id.into(),
            name: name.into(),
        }
    }

    #[test]
    fn same_named_characters_are_numbered() {
        let ducks = [
            duck(1, "ice-pack", "Ice Pack"),
            duck(2, "capybara", "Capybara"),
            duck(5, "ice-pack", "Ice Pack"),
            duck(7, "r&d", "R&D"),
        ];
        assert_eq!(
            duck_labels(&ducks),
            ["Ice Pack 1", "Capybara", "Ice Pack 2", "R&&D"]
        );
    }

    #[test]
    fn common_skin_needs_everyone() {
        assert_eq!(common_skin(&[]), None);
        let same = [duck(1, "fluff", "Fluff"), duck(2, "fluff", "Fluff")];
        assert_eq!(common_skin(&same), Some("fluff"));
        let mixed = [duck(1, "fluff", "Fluff"), duck(2, "pixel", "Pixel")];
        assert_eq!(common_skin(&mixed), None);
    }

    #[test]
    fn actions_match_the_frontend_contract() {
        let json = |action| serde_json::to_string(&action).unwrap();
        assert_eq!(
            json(TrayAction::AddDuck { skin_id: None }),
            r#"{"type":"add-duck","skinId":null}"#
        );
        assert_eq!(
            json(TrayAction::RemoveDuck { duck_id: 3 }),
            r#"{"type":"remove-duck","duckId":3}"#
        );
        assert_eq!(
            json(TrayAction::SetAllSkins {
                skin_id: "pixel".into()
            }),
            r#"{"type":"set-all-skins","skinId":"pixel"}"#
        );
        for (game, id) in [
            (Game::Toss, "toss"),
            (Game::CrownTag, "crownTag"),
            (Game::Penalty, "penalty"),
        ] {
            assert_eq!(
                json(TrayAction::ToggleGame { game }),
                format!(r#"{{"type":"toggle-game","game":"{id}"}}"#)
            );
        }
        let state: TrayState = serde_json::from_str(
            r#"{"ducks":[{"id":1,"skinId":"pixel","name":"Pixel"}],"paused":false,"game":null,"canAdd":true,"canRemove":false,"skins":[{"id":"pixel","name":"Pixel"}]}"#,
        )
        .unwrap();
        assert_eq!(state.ducks, [duck(1, "pixel", "Pixel")]);
        assert!(state.game.is_none() && state.can_add && !state.can_remove);
        assert_eq!(state.skins[0].error, None);
        let playing: TrayState = serde_json::from_str(
            r#"{"ducks":[{"id":1,"skinId":"pixel","name":"Pixel"}],"paused":true,"game":"penalty","canAdd":true,"canRemove":false}"#,
        )
        .unwrap();
        assert!(playing.game == Some(Game::Penalty) && playing.paused);
    }
}
