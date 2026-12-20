//! Desktop shortcuts only. Settings and Quit work even before the overlay
//! has started; the overlay owns pause and the current game.

use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, Emitter, Manager, Wry,
    menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem},
    tray::TrayIconBuilder,
};

use crate::settings_window;

const TRAY_ID: &str = "ponkotsu";
const TRAY_ACTION_EVENT: &str = "tray-action";

mod item {
    pub const SETTINGS: &str = "settings";
    pub const PAUSE: &str = "pause";
    pub const END_GAME: &str = "end-game";
    pub const QUIT: &str = "quit";
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum Game {
    Toss,
    CrownTag,
    Penalty,
}

#[derive(Serialize, Clone, Debug)]
#[serde(tag = "type", rename_all = "kebab-case")]
enum TrayAction {
    SetPaused { paused: bool },
    EndGame { game: Game },
}

#[derive(Deserialize, Default, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub struct TrayState {
    duck_count: usize,
    paused: bool,
    game: Option<Game>,
}

impl TrayState {
    fn action(&self, id: &str) -> Option<TrayAction> {
        match id {
            item::PAUSE if self.duck_count > 0 => Some(TrayAction::SetPaused {
                paused: !self.paused,
            }),
            item::END_GAME => self.game.map(|game| TrayAction::EndGame { game }),
            _ => None,
        }
    }

    fn tooltip(&self) -> String {
        let count = self.duck_count;
        let plural = if count == 1 { "" } else { "s" };
        let paused = if self.paused { ", paused" } else { "" };
        format!("Ponkotsu ({count} character{plural}{paused})")
    }
}

struct TrayMenu {
    menu: Menu<Wry>,
    pause: MenuItem<Wry>,
    end_game: MenuItem<Wry>,
    state: Mutex<TrayState>,
}

impl TrayMenu {
    fn new(app: &AppHandle) -> tauri::Result<Self> {
        let settings = MenuItem::with_id(app, item::SETTINGS, "Settings…", true, None::<&str>)?;
        let pause = MenuItem::with_id(app, item::PAUSE, "Pause", false, None::<&str>)?;
        let end_game = MenuItem::with_id(app, item::END_GAME, "End Game", true, None::<&str>)?;
        let quit = MenuItem::with_id(app, item::QUIT, "Quit Ponkotsu", true, None::<&str>)?;
        let menu = Menu::with_items(
            app,
            &[
                &settings,
                &pause,
                &PredefinedMenuItem::separator(app)?,
                &quit,
            ],
        )?;
        Ok(Self {
            menu,
            pause,
            end_game,
            state: Mutex::default(),
        })
    }

    fn apply(&self, next: TrayState) -> tauri::Result<()> {
        let mut state = self.state.lock().unwrap();
        if state.duck_count != next.duck_count {
            self.pause.set_enabled(next.duck_count > 0)?;
        }
        if state.paused != next.paused {
            self.pause
                .set_text(if next.paused { "Resume" } else { "Pause" })?;
        }
        // Keep the same native menu; switching games doesn't add a second item.
        match (state.game, next.game) {
            (None, Some(_)) => self.menu.insert(&self.end_game, 2)?,
            (Some(_), None) => self.menu.remove(&self.end_game)?,
            _ => {}
        }
        *state = next;
        Ok(())
    }
}

pub fn setup(app: &AppHandle) -> tauri::Result<()> {
    app.manage(TrayMenu::new(app)?);
    TrayIconBuilder::with_id(TRAY_ID)
        .icon(tauri::include_image!("./icons/tray.png"))
        .tooltip("Ponkotsu")
        .menu(&app.state::<TrayMenu>().menu)
        .show_menu_on_left_click(true)
        .on_menu_event(on_menu_event)
        .build(app)?;
    Ok(())
}

/// Tauri also forwards clicks from the per-character popup. Ignore those ids.
fn on_menu_event(app: &AppHandle, event: MenuEvent) {
    let id = event.id().as_ref();
    match id {
        item::SETTINGS => settings_window::open_soon(app),
        item::QUIT => app.exit(0),
        _ => {
            let action = app.state::<TrayMenu>().state.lock().unwrap().action(id);
            if let Some(action) = action
                && let Err(err) = app.emit(TRAY_ACTION_EVENT, action)
            {
                eprintln!("ponkotsu: failed to emit {TRAY_ACTION_EVENT}: {err}");
            }
        }
    }
}

#[tauri::command]
pub fn set_tray_state(app: AppHandle, state: TrayState) -> Result<(), String> {
    app.state::<TrayMenu>()
        .apply(state)
        .map_err(|e| e.to_string())?;
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        tray.set_tooltip(Some(state.tooltip()))
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn no_actions_before_startup_or_for_unrelated_menu_ids() {
        let state = TrayState::default();
        assert!(state.action(item::PAUSE).is_none());
        assert!(state.action(item::END_GAME).is_none());
        let playing = TrayState {
            duck_count: 1,
            game: Some(Game::Toss),
            ..state
        };
        assert!(playing.action("pet-menu-item").is_none());
    }

    #[test]
    fn pause_and_resume_match_the_frontend_contract() {
        let state: TrayState =
            serde_json::from_str(r#"{"duckCount":1,"paused":false,"game":null}"#).unwrap();
        assert_eq!(state.tooltip(), "Ponkotsu (1 character)");
        assert_eq!(
            serde_json::to_value(state.action(item::PAUSE)).unwrap(),
            json!({"type": "set-paused", "paused": true})
        );
        assert!(state.action(item::END_GAME).is_none());
        let paused: TrayState =
            serde_json::from_str(r#"{"duckCount":3,"paused":true,"game":"penalty"}"#).unwrap();
        assert_eq!(paused.tooltip(), "Ponkotsu (3 characters, paused)");
        assert_eq!(
            serde_json::to_value(paused.action(item::PAUSE)).unwrap(),
            json!({"type": "set-paused", "paused": false})
        );
    }

    #[test]
    fn end_game_targets_only_the_current_game_even_while_paused() {
        for id in ["toss", "crownTag", "penalty"] {
            let mut state: TrayState = serde_json::from_value(json!({
                "duckCount": 3, "paused": false, "game": id
            }))
            .unwrap();
            for paused in [false, true] {
                state.paused = paused;
                assert_eq!(
                    serde_json::to_value(state.action(item::END_GAME)).unwrap(),
                    json!({"type": "end-game", "game": id})
                );
            }
            state.game = None;
            assert!(state.action(item::END_GAME).is_none());
        }
    }
}
