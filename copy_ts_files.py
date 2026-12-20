import argparse
import json
import os
import re
from pathlib import Path


ROOT = Path(__file__).resolve().parent
SOURCE_DIR = ROOT / "talib" / "ta_codegen" / "output" / "ts" / "library" / "src"
FUNCTION_DIR = SOURCE_DIR / "func"
DESTINATION_DIR = ROOT / "ts"

MODULE_IMPORT = re.compile(
    r"""(?m)^(?P<prefix>[ \t]*(?:import|export)\b[^\r\n]*?\bfrom[ \t]*)
        (?P<quote>['"])(?P<specifier>[^'"]+)(?P=quote)""",
    re.VERBOSE,
)
SIDE_EFFECT_IMPORT = re.compile(
    r"""(?m)^(?P<prefix>[ \t]*import[ \t]*)
        (?P<quote>['"])(?P<specifier>[^'"]+)(?P=quote)""",
    re.VERBOSE,
)


class BundleGenerator:
    def __init__(self, source_dir: Path, destination_dir: Path) -> None:
        self.source_dir = source_dir.resolve()
        self.function_dir = (self.source_dir / "func").resolve()
        self.destination_dir = destination_dir.resolve()
        self.functions = {
            path.stem: path.resolve()
            for path in self.function_dir.glob("*.ts")
        }
        self.source_files = {
            path.resolve()
            for path in self.source_dir.rglob("*.ts")
        }
        self.writing_functions: set[Path] = set()
        self.written_functions: set[Path] = set()
        self.writing_support: set[Path] = set()
        self.written_support: set[Path] = set()
        self.function_copy_count = 0
        self.support_copy_count = 0

    @staticmethod
    def _module_matches(text: str) -> list[re.Match[str]]:
        matches = list(MODULE_IMPORT.finditer(text))
        matches.extend(SIDE_EFFECT_IMPORT.finditer(text))
        return sorted(matches, key=lambda match: match.start("specifier"))

    def _resolve_import(self, source_file: Path, specifier: str) -> Path:
        if not specifier.startswith("."):
            raise ValueError(
                f"Import externo en {source_file.relative_to(self.source_dir)}: "
                f"{specifier}"
            )

        target = (source_file.parent / specifier).resolve()
        if target not in self.source_files and target.suffix != ".ts":
            target = target.with_suffix(".ts")

        if target not in self.source_files:
            raise ValueError(
                f"No se encuentra {specifier!r}, importado por "
                f"{source_file.relative_to(self.source_dir)}"
            )
        return target

    @staticmethod
    def _specifier(from_file: Path, to_file: Path) -> str:
        result = os.path.relpath(to_file, from_file.parent).replace(os.sep, "/")
        return result if result.startswith(".") else f"./{result}"

    def _rewrite_module(
        self,
        source_file: Path,
        destination_file: Path,
        bundle_root: Path,
        ancestors: tuple[str, ...],
    ) -> str:
        text = source_file.read_text(encoding="utf-8")
        matches = self._module_matches(text)
        chunks: list[str] = []
        cursor = 0

        for match in matches:
            target = self._resolve_import(source_file, match.group("specifier"))
            if target.parent == self.function_dir:
                target_file = self._copy_function(
                    target.stem,
                    bundle_root / target.stem,
                    ancestors,
                )
            else:
                target_file = self._copy_support(target, bundle_root, ancestors)

            start, end = match.span("specifier")
            chunks.append(text[cursor:start])
            chunks.append(self._specifier(destination_file, target_file))
            cursor = end

        chunks.append(text[cursor:])
        return "".join(chunks)

    def _copy_function(
        self,
        name: str,
        bundle_root: Path,
        ancestors: tuple[str, ...] = (),
    ) -> Path:
        if name not in self.functions:
            raise ValueError(f"No existe el indicador {name!r}")
        if name in ancestors:
            chain = " -> ".join((*ancestors, name))
            raise ValueError(f"Dependencia circular entre indicadores: {chain}")

        destination_file = bundle_root / "index.ts"
        if destination_file in self.written_functions:
            return destination_file
        if destination_file in self.writing_functions:
            chain = " -> ".join((*ancestors, name))
            raise ValueError(f"Dependencia circular entre indicadores: {chain}")

        self.writing_functions.add(destination_file)
        source_file = self.functions[name]
        rewritten = self._rewrite_module(
            source_file,
            destination_file,
            bundle_root,
            (*ancestors, name),
        )
        destination_file.parent.mkdir(parents=True, exist_ok=True)
        destination_file.write_text(rewritten, encoding="utf-8")
        (bundle_root / "package.json").write_text(
            json.dumps({"private": True, "type": "module"}, indent=2) + "\n",
            encoding="utf-8",
        )
        self.writing_functions.remove(destination_file)
        self.written_functions.add(destination_file)
        self.function_copy_count += 1
        return destination_file

    def _copy_support(
        self,
        source_file: Path,
        bundle_root: Path,
        ancestors: tuple[str, ...],
    ) -> Path:
        relative = source_file.relative_to(self.source_dir)
        destination_file = bundle_root / relative
        if destination_file in self.written_support:
            return destination_file
        if destination_file in self.writing_support:
            return destination_file

        self.writing_support.add(destination_file)
        rewritten = self._rewrite_module(
            source_file,
            destination_file,
            bundle_root,
            ancestors,
        )
        destination_file.parent.mkdir(parents=True, exist_ok=True)
        destination_file.write_text(rewritten, encoding="utf-8")
        self.writing_support.remove(destination_file)
        self.written_support.add(destination_file)
        self.support_copy_count += 1
        return destination_file

    def generate(self, names: list[str]) -> None:
        self.destination_dir.mkdir(parents=True, exist_ok=True)
        for name in names:
            self._copy_function(
                name,
                self.destination_dir / name,
                (),
            )

        for name in names:
            for entry_point in (self.destination_dir / name).rglob("index.ts"):
                self._validate_bundle(entry_point.parent)

    def _validate_bundle(self, bundle_root: Path) -> None:
        bundle_files = {
            path.resolve() for path in bundle_root.rglob("*.ts")
        }
        for source_file in bundle_root.rglob("*.ts"):
            for match in self._module_matches(
                source_file.read_text(encoding="utf-8")
            ):
                specifier = match.group("specifier")
                if not specifier.startswith("."):
                    raise ValueError(
                        f"Import externo en {source_file.relative_to(bundle_root)}: "
                        f"{specifier}"
                    )

                target = (source_file.parent / specifier).resolve()
                if target not in bundle_files:
                    raise ValueError(
                        f"Import fuera de {bundle_root.name}/ o inexistente: "
                        f"{source_file.relative_to(bundle_root)} -> {specifier}"
                    )


def normalize_name(name: str) -> str:
    return re.sub(r"[^a-z0-9]", "", name.lower())


def main() -> None:
    parser = argparse.ArgumentParser(
        description=(
            "Genera una carpeta autónoma por indicador TypeScript. "
            "Las dependencias de indicadores se copian recursivamente dentro "
            "de cada carpeta."
        )
    )
    parser.add_argument(
        "--indicator",
        help="Genera solo este indicador (por ejemplo: rsi o HT_TRENDLINE).",
    )
    args = parser.parse_args()

    if not SOURCE_DIR.is_dir():
        raise SystemExit(f"No existe el origen TypeScript generado: {SOURCE_DIR}")
    if not FUNCTION_DIR.is_dir():
        raise SystemExit(f"No existe el directorio de indicadores: {FUNCTION_DIR}")

    functions = {
        path.stem: path
        for path in FUNCTION_DIR.glob("*.ts")
    }
    if not functions:
        raise SystemExit(f"No hay módulos .ts de indicadores en {FUNCTION_DIR}")

    if args.indicator:
        requested = normalize_name(args.indicator)
        matches = [
            name for name in functions
            if normalize_name(name) == requested
        ]
        if not matches:
            choices = ", ".join(sorted(functions))
            raise SystemExit(
                f"Indicador desconocido: {args.indicator}. Disponibles: {choices}"
            )
        if len(matches) > 1:
            raise SystemExit(
                f"Nombre ambiguo: {args.indicator}. Coincide con: "
                f"{', '.join(sorted(matches))}"
            )
        names = matches
    else:
        names = sorted(functions)

    generator = BundleGenerator(SOURCE_DIR, DESTINATION_DIR)
    try:
        generator.generate(names)
    except (OSError, ValueError) as error:
        raise SystemExit(str(error)) from error

    print(
        f"Generados {len(names)} indicadores en {DESTINATION_DIR} "
        f"({generator.function_copy_count} copias de indicadores y "
        f"{generator.support_copy_count} archivos de soporte)."
    )


if __name__ == "__main__":
    main()
