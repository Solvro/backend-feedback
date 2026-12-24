"""Looks for a setup that is written correctly but does not work."""

from urllib.parse import urlsplit

from django.conf import settings

from reports import discord, github


def problems(application):
    """What stops this application's reports, in words for a superuser."""
    found = []
    if not application.is_active:
        found.append("Aplikacja jest wyłączona i nie przyjmuje zgłoszeń.")
    if not application.allowed_origins and not application.preview_origin_pattern:
        found.append("Lista adresów jest pusta: żadna strona nie wyśle zgłoszenia.")
    if not application.moderators.filter(is_active=True).exists():
        found.append(
            "Brak aktywnych moderatorów: zgłoszenia zobaczą tylko administratorzy."
        )
    if not application.page_routes:
        found.append(
            "Lista szablonów stron jest pusta: na GitHubie nie będzie widać, "
            "której strony dotyczy zgłoszenie."
        )
    if (
        application.pr_mode == application.PrMode.AUTO
        and not application.preview_origin_pattern
    ):
        found.append(
            "Brak adresu podglądów: żadne zgłoszenie nie trafi od razu do pull requesta."
        )
    found.append(_github(application))
    found.append(_pictures())
    if application.discord_channel_id:
        found.append(discord.channel_problem(application.discord_channel_id))
        found.append(_buttons(application))
    else:
        found.append("Brak kanału na Discordzie: nikt nie dostanie powiadomień.")
    return [problem for problem in found if problem]


def _github(application):
    if not application.github_repo:
        return "Brak repozytorium GitHub: zgłoszeń nie da się opublikować."
    if not github.configured():
        return "Usługa nie ma dostępu do GitHuba: zgłoszeń nie da się opublikować."
    return github.repository_problem(application.github_repo)


def _buttons(application):
    linked = application.moderators.filter(is_active=True, discord_id__isnull=False)
    if not settings.DISCORD_PUBLIC_KEY or linked.exists():
        return ""
    return (
        "Żaden moderator nie ma w panelu numeru konta na Discordzie, więc przyciski "
        "pod wiadomościami nie zadziałają."
    )


def _pictures():
    host = urlsplit(settings.PUBLIC_BASE_URL).hostname
    if host in ("localhost", "127.0.0.1", "::1"):
        return (
            f"PUBLIC_BASE_URL to {settings.PUBLIC_BASE_URL}: GitHub nie pobierze "
            "obrazów, a linki z Discorda zadziałają tylko na tym komputerze."
        )
    return ""
