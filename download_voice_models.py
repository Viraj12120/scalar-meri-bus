from pathlib import Path
import argparse
import shutil
from urllib.request import Request, urlopen

ASR = "https://huggingface.co/Systran/faster-whisper-base/resolve/ebe41f7/"
TTS = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/"


def download(url, target):
    if target.is_file() and target.stat().st_size > 0:
        return
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_suffix(target.suffix + ".part")
    print(f"Downloading {target.name}", flush=True)
    with urlopen(Request(url, headers={"User-Agent": "MeriBus-model-setup/1.0"}), timeout=90) as source:
        with temporary.open("wb") as output:
            shutil.copyfileobj(source, output)
    temporary.replace(target)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("directory", type=Path, nargs="?", default=Path("models"))
    directory = parser.parse_args().directory
    for name in ("config.json", "model.bin", "tokenizer.json", "vocabulary.txt"):
        download(ASR + name + "?download=true", directory / "whisper-base" / name)
    for name in ("kokoro-v1.0.int8.onnx", "voices-v1.0.bin"):
        download(TTS + name, directory / name)


if __name__ == "__main__":
    main()
