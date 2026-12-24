# Solvro Feedback

Usługa, która zbiera zgłoszenia (błędy, pomysły, pytania) z aplikacji Solvro. Zgłoszenia są prywatne. Moderator sprawdza każde z nich w panelu i dopiero wtedy powstaje issue albo komentarz na GitHubie, bez danych osoby zgłaszającej.

- `backend/` - usługa w Django: API, panel, kolejka wiadomości do GitHuba i Discorda
- `packages/feedback/` - widżet `@solvro/feedback`: przycisk i formularz dla aplikacji (React, Next.js albo jeden skrypt). Opis: [`README.md`](packages/feedback/README.md), podłączanie: [`INTEGRATION.md`](packages/feedback/INTEGRATION.md) (po angielsku)
- `examples/` - strona do wypróbowania widżetu, także bez usługi, i mała aplikacja Next.js
- `openapi.json` - opis API, z którego korzysta widżet
- [`backend/DEPLOY.md`](backend/DEPLOY.md) - wdrożenie, kopie zapasowe i czas przechowywania danych (po angielsku)

## 🚀 Uruchomienie lokalne

Potrzebny jest Python 3.13. Wszystkie polecenia uruchamiaj w katalogu `backend/`.

```bash
python -m venv .venv
source .venv/bin/activate        # Windows: .venv\Scripts\activate
pip install -r requirements.txt -r requirements-dev.txt
cp .env.example .env
python manage.py migrate
python manage.py seed_demo       # konto admin@solvro.pl / admin i przykładowa aplikacja
python manage.py runserver 8100
```

Wiadomości do GitHuba i Discorda wysyła osobny proces, który usuwa też stare dane. Uruchom go w drugim terminalu:

```bash
python manage.py work
```

Bez dostępu do GitHuba w `.env` (`GITHUB_TOKEN` albo aplikacja GitHub) nic nie trafi na GitHuba, a reszta działa normalnie.

Widżet wypróbujesz bez usługi. Potrzebny jest Node.js 22.18 lub nowszy i pnpm 11, a polecenia uruchamiaj w głównym katalogu:

```bash
pnpm install
pnpm dev
```

## ✅ Sprawdzanie zmian

Usługa (w katalogu `backend/`):

```bash
ruff check . && ruff format --check .
python manage.py test
python manage.py spectacular --file ../openapi.json --format openapi-json
```

Widżet (w głównym katalogu):

```bash
pnpm format:check && pnpm typecheck
pnpm test
pnpm test:browser   # wszystkie przeglądarki; raz: pnpm --filter playground exec playwright install
pnpm test:service   # widżet razem z usługą
```

Zmiana w `openapi.json` to zmiana kontraktu z widżetem, więc najpierw ją uzgodnij. Testy wyścigów między procesami działają tylko na PostgreSQL (ustaw `DB_*` w `.env`); CI uruchamia je zawsze.

---

## 🤝 Kontrybucja

Chcesz pomóc w rozwoju projektu? Super!

1. Sforkuj repozytorium (jeśli nie jesteś członkiem organizacji)
2. Stwórz branch dla swojej funkcji (`git checkout -b feat/123-amazing-feature`)
3. Commituj zmiany (`git commit -m "feat(api): add report endpoint validation"`)
4. Wypchnij branch (`git push origin feat/123-amazing-feature`)
5. Otwórz Pull Request

Aby współpraca była płynna, trzymajmy się poniższych zasad.

### 🪾 Nazewnictwo branchy

Każdy branch powinien zawierać **prefiks typu zmiany** i **numer GitHub Issue**.

**Format**

```text
<prefix>/<issue>-short-description
```

**Dostępne prefiksy**

- `feat/` - nowe funkcje
- `fix/` - poprawki błędów
- `hotfix/` - krytyczne poprawki produkcyjne
- `design/` - zmiany UI/UX
- `refactor/` - poprawa kodu bez zmiany działania
- `test/` - testy
- `docs/` - dokumentacja

**Przykłady**

```text
feat/123-add-github-integration
fix/87-report-validation-error
refactor/210-cleanup-services
```

---

### 🧹 Pre-commit i jakość kodu

W projekcie używamy [pre-commit](https://pre-commit.com/) oraz [ruff](https://docs.astral.sh/ruff/) do automatycznego lintowania i formatowania kodu.

**Instalacja narzędzi deweloperskich**

```bash
pip install -r requirements-dev.txt
```

**Instalacja hooków pre-commit**

```bash
pre-commit install
```

**Ręczne uruchomienie wszystkich hooków**

```bash
pre-commit run --all-files
```

Po instalacji hooków, przy każdym `git commit` automatycznie uruchomią się:
- `ruff` – linting i sortowanie importów
- `ruff-format` – formatowanie kodu

---

### ✍️ Format commitów

Stosujemy [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/).

**Format**

```text
<type>(opcjonalny scope): opis w czasie teraźniejszym
```

**Typy commitów**

- `feat:` - nowa funkcjonalność
- `fix:` - naprawa błędu
- `docs:` - dokumentacja
- `refactor:` - poprawa struktury kodu
- `test:` - testy
- `chore:` - zmiany konfiguracyjne, dependency itp.

**Przykłady**

```bash
feat(auth): add Solvro auth integration
fix(report): validate max 5 attachments
docs: update README with local setup
```

## 📄 Licencja

[MIT](LICENSE)
