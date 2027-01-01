// Keep the microphone and the actual speaker signal on the same audio clock.
// Send 20 ms frames at the recognizer's sample rate, without monitoring the mic.
class VoiceInput extends AudioWorkletProcessor {
    mic = new Float32Array(320);
    reference = new Float32Array(320);
    offset = 0;
    phase = 0;
    micSum = 0;
    referenceSum = 0;
    count = 0;

    process(inputs, outputs) {
        const input = inputs[0][0];
        const speaker = inputs[1][0];
        for (let i = 0; i < outputs[0][0].length; i++) {
            this.micSum += input?.[i] ?? 0;
            this.referenceSum += speaker?.[i] ?? 0;
            this.count++;
            this.phase += 16000;
            if (this.phase < sampleRate) continue;
            this.phase -= sampleRate;
            this.mic[this.offset] = this.micSum / this.count;
            this.reference[this.offset] = this.referenceSum / this.count;
            this.micSum = this.referenceSum = this.count = 0;
            if (++this.offset === this.mic.length) {
                this.port.postMessage(
                    { mic: this.mic, reference: this.reference },
                    [this.mic.buffer, this.reference.buffer],
                );
                this.mic = new Float32Array(320);
                this.reference = new Float32Array(320);
                this.offset = 0;
            }
        }
        return true;
    }
}

registerProcessor('voice-input', VoiceInput);
