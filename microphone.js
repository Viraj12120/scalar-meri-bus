class MeriMicrophone extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Float32Array(Math.round(sampleRate * .032));
    this.offset = 0;
  }

  process(inputs, outputs) {
    outputs[0]?.[0]?.fill(0);
    const channel = inputs[0]?.[0];
    if (!channel) return true;
    for (const sample of channel) {
      this.block[this.offset++] = sample;
      if (this.offset === this.block.length) {
        this.port.postMessage(this.block, [this.block.buffer]);
        this.block = new Float32Array(this.offset);
        this.offset = 0;
      }
    }
    return true;
  }
}

registerProcessor('meri-microphone', MeriMicrophone);
