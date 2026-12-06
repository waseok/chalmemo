use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppState {
    pub version: u32,
    pub active_tab_id: String,
    pub tabs: Vec<Tab>,
    pub settings: Settings,
    pub window: WindowState,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Tab {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub manual_title: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_path: Option<String>,
    pub content: Value,
    pub order: u32,
    /// 탭별 포스트잇 색. None이면 기존 전역 설정 색을 사용
    #[serde(default)]
    pub paper_color: Option<String>,
    /// 스크롤해도 위에 남는 문단의 1부터 시작하는 번호. 0이면 고정 없음
    #[serde(default, rename = "stickyBlockIndex", alias = "stickyBlockCount")]
    pub sticky_block_index: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub always_on_top: bool,
    pub opacity: f64,
    pub paper_color: String,
    pub font_size: u32,
    pub shortcut: String,
    #[serde(default)]
    pub global_capture: bool,
    pub capture_timestamp: bool,
    pub autostart: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowState {
    pub x: Option<i32>,
    pub y: Option<i32>,
    pub width: f64,
    pub height: f64,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            always_on_top: true,
            opacity: 1.0,
            paper_color: "yellow".into(),
            font_size: 14,
            shortcut: "Ctrl+Alt+M".into(),
            global_capture: false,
            capture_timestamp: false,
            autostart: true,
        }
    }
}

impl Default for WindowState {
    fn default() -> Self {
        Self {
            x: None,
            y: None,
            width: 380.0,
            height: 520.0,
        }
    }
}

fn empty_doc() -> Value {
    serde_json::json!({
        "type": "doc",
        "content": [{ "type": "paragraph" }]
    })
}

impl Default for AppState {
    fn default() -> Self {
        let id = uuid::Uuid::new_v4().to_string();
        Self {
            version: 4,
            active_tab_id: id.clone(),
            tabs: vec![Tab {
                id,
                title: "메모 1".into(),
                manual_title: Some(false),
                file_path: None,
                content: empty_doc(),
                order: 0,
                paper_color: None,
                sticky_block_index: 0,
            }],
            settings: Settings::default(),
            window: WindowState::default(),
        }
    }
}

pub fn data_dir() -> Result<PathBuf, String> {
    let base = dirs::data_dir().ok_or("AppData 경로를 찾을 수 없습니다")?;
    let dir = base.join("찰메모");
    // 예전 Memo 폴더가 있으면 한 번만 이전합니다.
    let legacy = base.join("Memo");
    if !dir.exists() && legacy.exists() {
        fs::rename(&legacy, &dir).map_err(|e| format!("데이터 폴더 이전 실패: {e}"))?;
    }
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    fs::create_dir_all(dir.join("attachments")).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn state_path() -> Result<PathBuf, String> {
    Ok(data_dir()?.join("notes.json"))
}

pub fn load_state() -> Result<AppState, String> {
    let path = state_path()?;
    if !path.exists() {
        let state = AppState::default();
        save_state(&state)?;
        return Ok(state);
    }
    let raw = fs::read_to_string(&path).map_err(|e| e.to_string())?;
    let mut state: AppState = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    let changed = migrate_state(&mut state) | normalize_window_state(&mut state.window);
    if changed {
        save_state(&state)?;
    }
    Ok(state)
}

fn normalize_window_state(window: &mut WindowState) -> bool {
    let defaults = WindowState::default();
    let invalid_position = match (window.x, window.y) {
        (Some(x), Some(y)) => x <= -10_000 || y <= -10_000,
        (None, None) => false,
        _ => true,
    };
    let invalid_size = !window.width.is_finite()
        || !window.height.is_finite()
        || window.width < 280.0
        || window.height < 320.0;

    if !invalid_position && !invalid_size {
        return false;
    }

    if invalid_position {
        window.x = defaults.x;
        window.y = defaults.y;
    }
    if invalid_size {
        window.width = defaults.width;
        window.height = defaults.height;
    }
    true
}

fn migrate_state(state: &mut AppState) -> bool {
    let mut changed = false;
    if state.version < 2 {
        state.settings.autostart = true;
        changed = true;
    }
    if state.version < 3 {
        // 0.1.13까지는 첫 문단부터 N개를 고정해 화면을 덮을 수 있었습니다.
        // 새 단일 문단 방식과 의미가 다르므로 기존 잘못된 범위는 안전하게 해제합니다.
        for tab in &mut state.tabs {
            tab.sticky_block_index = 0;
        }
        changed = true;
    }
    if state.version < 4 {
        // 예전 버전의 배경 캡처와 자동 실행을 끄어
        // 보안 프로그램·화면 캡처 도구와의 충돌을 방지합니다.
        state.settings.global_capture = false;
        state.settings.autostart = false;
        changed = true;
    }
    if changed {
        state.version = 4;
    }
    changed
}

pub fn save_state(state: &AppState) -> Result<(), String> {
    let path = state_path()?;
    let raw = serde_json::to_string_pretty(state).map_err(|e| e.to_string())?;
    fs::write(path, raw).map_err(|e| e.to_string())
}

pub fn save_attachment(bytes: &[u8], ext: &str) -> Result<String, String> {
    let dir = data_dir()?.join("attachments");
    let name = format!("{}.{}", uuid::Uuid::new_v4(), ext);
    let path = dir.join(&name);
    fs::write(&path, bytes).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_state_migrates_to_safe_defaults() {
        let mut old = AppState::default();
        old.version = 1;
        old.settings.autostart = false;

        assert!(migrate_state(&mut old));
        assert_eq!(old.version, 4);
        assert!(!old.settings.autostart);
        assert!(!old.settings.global_capture);
    }

    #[test]
    fn legacy_multi_block_sticky_state_is_cleared() {
        let mut old = AppState::default();
        old.version = 2;
        old.tabs[0].sticky_block_index = 9;

        assert!(migrate_state(&mut old));
        assert_eq!(old.version, 4);
        assert_eq!(old.tabs[0].sticky_block_index, 0);
    }

    #[test]
    fn version_three_state_disables_background_capture_and_autostart() {
        let mut old = AppState::default();
        old.version = 3;
        old.settings.global_capture = true;
        old.settings.autostart = true;

        assert!(migrate_state(&mut old));
        assert_eq!(old.version, 4);
        assert!(!old.settings.global_capture);
        assert!(!old.settings.autostart);
    }

    #[test]
    fn minimized_windows_bounds_are_reset() {
        let mut window = WindowState {
            x: Some(-32_000),
            y: Some(-32_000),
            width: 208.0,
            height: 55.0,
        };

        assert!(normalize_window_state(&mut window));
        assert_eq!(window.x, None);
        assert_eq!(window.y, None);
        assert_eq!(window.width, 380.0);
        assert_eq!(window.height, 520.0);
    }

    #[test]
    fn secondary_monitor_bounds_are_kept() {
        let mut window = WindowState {
            x: Some(-1_920),
            y: Some(0),
            width: 380.0,
            height: 520.0,
        };

        assert!(!normalize_window_state(&mut window));
        assert_eq!(window.x, Some(-1_920));
    }
}
