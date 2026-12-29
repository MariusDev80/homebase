//! Texts of the native consent dialogs (spec app-launchers §5.4). Pure: everything shown comes
//! from the disk facts, never from the label or the icon (T4), so a script cannot influence what
//! the user reads. The time zone is a parameter: the crate never reads the system zone (ADR-003).

use super::inspect::FileFacts;
use jiff::tz::TimeZone;
use jiff::Timestamp;

pub const DIALOG_TITLE: &str = "Homebase : lancement d'application";

/// Seconds between 1601-01-01 (FILETIME epoch) and 1970-01-01.
const FILETIME_UNIX_OFFSET_SECONDS: i64 = 11_644_473_600;
const TICKS_PER_SECOND: u64 = 10_000_000;

const CLOSING: &str = "Homebase le lancera seulement quand vous cliquerez dessus, sans argument, avec vos droits habituels (jamais en administrateur). Si le fichier change, Homebase vous redemandera votre accord. N'autorisez que des programmes que vous connaissez.";
const QUESTION: &str = "Autoriser Homebase à lancer ce programme ?";
const FROM_INTERNET: &str = "Provenance : téléchargé depuis Internet";
const UNKNOWN_DATE: &str = "date inconnue";

/// KiB, MiB, GiB with one decimal and a comma (« 152,3 Mo »); under 1 Ko, bytes.
pub fn format_size(bytes: u64) -> String {
    const UNITS: [(&str, u128); 3] = [("Ko", 1 << 10), ("Mo", 1 << 20), ("Go", 1 << 30)];
    if bytes < 1024 {
        return format!("{bytes} octets");
    }
    let bytes = u128::from(bytes);
    let mut index = UNITS
        .iter()
        .rposition(|(_, size)| bytes >= *size)
        .unwrap_or(0);
    // Tenths of the unit, rounded to the nearest; 1023,96 Ko is shown as 1,0 Mo.
    let tenths = |index: usize| (bytes * 10 + UNITS[index].1 / 2) / UNITS[index].1;
    if tenths(index) >= 10_240 && index + 1 < UNITS.len() {
        index += 1;
    }
    let value = tenths(index);
    format!("{},{} {}", value / 10, value % 10, UNITS[index].0)
}

/// `JJ/MM/AAAA HH:MM` of a FILETIME in `zone`.
pub fn format_write_time(filetime: u64, zone: &TimeZone) -> String {
    let seconds = i64::try_from(filetime / TICKS_PER_SECOND)
        .ok()
        .and_then(|s| s.checked_sub(FILETIME_UNIX_OFFSET_SECONDS));
    let Some(timestamp) = seconds.and_then(|s| Timestamp::from_second(s).ok()) else {
        return UNKNOWN_DATE.to_owned();
    };
    let local = zone.to_datetime(timestamp);
    format!(
        "{:02}/{:02}/{:04} {:02}:{:02}",
        local.day(),
        local.month(),
        local.year(),
        local.hour(),
        local.minute()
    )
}

fn file_name(path: &str) -> &str {
    path.rsplit('\\').next().unwrap_or(path)
}

fn size_and_date(size: u64, write_time: u64, zone: &TimeZone) -> String {
    format!(
        "{} · modifié le {}",
        format_size(size),
        format_write_time(write_time, zone)
    )
}

fn provenance(facts: &FileFacts) -> String {
    if facts.from_internet {
        format!("\n{FROM_INTERNET}")
    } else {
        String::new()
    }
}

/// (title, body) of the dialog of an addition.
pub fn add_text(facts: &FileFacts, zone: &TimeZone) -> (String, String) {
    let body = format!(
        "{QUESTION}\n\nProgramme : {}\nChemin : {}\nTaille : {}{}\n\n{CLOSING}",
        file_name(&facts.path),
        facts.path,
        size_and_date(facts.size, facts.write_time, zone),
        provenance(facts)
    );
    (DIALOG_TITLE.to_owned(), body)
}

/// (title, body) of the reconfirmation of a program whose file changed since the consent.
pub fn changed_text(
    previous_size: u64,
    previous_write_time: u64,
    facts: &FileFacts,
    zone: &TimeZone,
) -> (String, String) {
    let body = format!(
        "Le programme {} a changé depuis votre accord (probablement une mise à jour).\n\nChemin : {}\nAvant : {}\nMaintenant : {}{}\n\n{QUESTION}\n\n{CLOSING}",
        file_name(&facts.path),
        facts.path,
        size_and_date(previous_size, previous_write_time, zone),
        size_and_date(facts.size, facts.write_time, zone),
        provenance(facts)
    );
    (DIALOG_TITLE.to_owned(), body)
}

/// (title, body) of the reconfirmation of a row whose seal does not verify (restored backup,
/// another installation, lost key).
pub fn unconfirmed_text(facts: &FileFacts, zone: &TimeZone) -> (String, String) {
    let body = format!(
        "L'accord pour {} vient d'une sauvegarde restaurée ou d'une autre installation de Homebase : confirmez-le sur ce PC.\n\nChemin : {}\nTaille : {}{}\n\n{QUESTION}\n\n{CLOSING}",
        file_name(&facts.path),
        facts.path,
        size_and_date(facts.size, facts.write_time, zone),
        provenance(facts)
    );
    (DIALOG_TITLE.to_owned(), body)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::net::targets::task_dialog::wide;
    use crate::time::formats::parse_time_zone;

    const PATH: &str = r"C:\Program Files\Mozilla Firefox\firefox.exe";
    /// 2026-12-29T10:30:00Z as a FILETIME.
    const WRITE_TIME: u64 = (1_798_540_200 + 11_644_473_600) * 10_000_000;

    fn facts(from_internet: bool) -> FileFacts {
        FileFacts {
            path: PATH.to_owned(),
            size: 159_744_000,
            write_time: WRITE_TIME,
            from_internet,
        }
    }

    fn paris() -> TimeZone {
        parse_time_zone("Europe/Paris").expect("zone")
    }

    #[test]
    fn sizes_use_base_1024_with_a_comma() {
        assert_eq!(format_size(0), "0 octets");
        assert_eq!(format_size(1023), "1023 octets");
        assert_eq!(format_size(1024), "1,0 Ko");
        assert_eq!(format_size(1536), "1,5 Ko");
        assert_eq!(format_size(159_744_000), "152,3 Mo");
        assert_eq!(format_size(1 << 20), "1,0 Mo");
        assert_eq!(format_size((1 << 20) - 1), "1,0 Mo");
        assert_eq!(format_size(3 << 30), "3,0 Go");
        assert_eq!(format_size(u64::MAX), "17179869184,0 Go");
    }

    #[test]
    fn the_write_time_is_shown_in_the_given_zone() {
        assert_eq!(format_write_time(WRITE_TIME, &paris()), "29/12/2026 11:30");
        assert_eq!(
            format_write_time(WRITE_TIME, &TimeZone::UTC),
            "29/12/2026 10:30"
        );
        assert_eq!(format_write_time(0, &TimeZone::UTC), "01/01/1601 00:00");
        assert_eq!(format_write_time(u64::MAX, &TimeZone::UTC), UNKNOWN_DATE);
    }

    fn assert_common(body: &str) {
        assert!(body.contains(PATH), "full path");
        assert!(body.contains("152,3 Mo"), "formatted size");
        assert!(body.contains("sans argument"));
        assert!(body.contains("jamais en administrateur"));
        assert!(body.contains("firefox.exe"));
        assert!(!body.contains('\0'));
        assert!(wide(body).is_some());
    }

    #[test]
    fn the_addition_text_shows_the_facts() {
        let (title, body) = add_text(&facts(false), &paris());
        assert_eq!(title, DIALOG_TITLE);
        assert_common(&body);
        assert!(body.starts_with(
            "Autoriser Homebase à lancer ce programme ?\n\nProgramme : firefox.exe\nChemin : "
        ));
        assert!(body.contains("Taille : 152,3 Mo · modifié le 29/12/2026 11:30"));
        assert!(!body.contains("Provenance"));
        assert!(wide(&title).is_some());
    }

    #[test]
    fn the_provenance_line_only_appears_for_downloaded_files() {
        let (_, with) = add_text(&facts(true), &paris());
        assert!(with.contains("\nProvenance : téléchargé depuis Internet\n\n"));
        for build in [
            add_text(&facts(false), &paris()),
            changed_text(1, 2, &facts(false), &paris()),
            unconfirmed_text(&facts(false), &paris()),
        ] {
            assert!(!build.1.contains("Provenance"));
        }
        assert!(changed_text(1, 2, &facts(true), &paris())
            .1
            .contains("Provenance"));
        assert!(unconfirmed_text(&facts(true), &paris())
            .1
            .contains("Provenance"));
    }

    #[test]
    fn the_changed_text_shows_before_and_after() {
        let (_, body) = changed_text(2048, WRITE_TIME - 864_000_000_000, &facts(false), &paris());
        assert_common(&body);
        assert!(body.starts_with("Le programme firefox.exe a changé depuis votre accord"));
        assert!(body.contains("Avant : 2,0 Ko · modifié le 28/12/2026 11:30"));
        assert!(body.contains("Maintenant : 152,3 Mo · modifié le 29/12/2026 11:30"));
        assert!(body.ends_with("N'autorisez que des programmes que vous connaissez."));
    }

    #[test]
    fn the_unconfirmed_text_explains_where_the_consent_comes_from() {
        let (_, body) = unconfirmed_text(&facts(false), &paris());
        assert_common(&body);
        assert!(body.starts_with("L'accord pour firefox.exe vient d'une sauvegarde restaurée"));
        assert!(body.contains("confirmez-le sur ce PC"));
    }
}

#[cfg(test)]
mod focus_tests {
    use crate::net::targets::consent::WindowState;

    struct Plain;

    impl WindowState for Plain {
        fn is_visible(&self) -> bool {
            true
        }

        fn is_minimized(&self) -> bool {
            false
        }
    }

    /// A window state that does not know about focus (the network consent) is never « active ».
    #[test]
    fn is_focused_defaults_to_false() {
        assert!(Plain.can_host_dialog());
        assert!(!Plain.is_focused());
    }
}
