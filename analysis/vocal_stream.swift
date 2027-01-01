import Foundation
import AVFoundation
import SoundAnalysis
import CoreMedia

// Local persistent sound classifier. Input: little-endian UInt32 frame count,
// followed by mono signed PCM16 at 22050 Hz. Output: JSON lines (no audio).
let sampleRate = 22050.0
let voiceLabels: Set<String> = ["singing", "choir_singing", "yodeling", "rapping", "humming"]
let outputLock = NSLock()
func emit(_ value: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: value) else { return }
    outputLock.lock(); defer { outputLock.unlock() }
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data([10]))
}
final class Observer: NSObject, SNResultsObserving {
    let completion = DispatchSemaphore(value: 0)
    func request(_ request: SNRequest, didProduce result: SNResult) {
        guard let result = result as? SNClassificationResult else { return }
        let start = CMTimeGetSeconds(result.timeRange.start)
        let end = CMTimeGetSeconds(CMTimeRangeGetEnd(result.timeRange))
        guard start.isFinite && end.isFinite else { return }
        let vocals = result.classifications.filter { voiceLabels.contains($0.identifier) }
        let best = vocals.max { $0.confidence < $1.confidence }
        let music = result.classifications.first { $0.identifier == "music" }?.confidence ?? 0
        emit(["kind": "result", "start": start, "end": end, "score": best?.confidence ?? 0, "label": best?.identifier ?? "", "music": music])
    }
    func request(_ request: SNRequest, didFailWithError error: Error) {
        emit(["kind": "error", "error": error.localizedDescription]); completion.signal()
    }
    func requestDidComplete(_ request: SNRequest) { completion.signal() }
}
func readExactly(_ size: Int) throws -> Data? {
    var result = Data(); result.reserveCapacity(size)
    while result.count < size {
        guard let chunk = try FileHandle.standardInput.read(upToCount: size - result.count), !chunk.isEmpty else {
            if result.isEmpty { return nil }
            throw NSError(domain: "MascotAudio", code: 1, userInfo: [NSLocalizedDescriptionKey: "Truncated PCM input"])
        }
        result.append(chunk)
    }
    return result
}
func run() throws {
    let request = try SNClassifySoundRequest(classifierIdentifier: .version1)
    let supported = Set(request.knownClassifications).intersection(voiceLabels)
    guard supported.contains("singing") else { throw NSError(domain: "MascotAudio", code: 2, userInfo: [NSLocalizedDescriptionKey: "Sound Analysis singing label unavailable"]) }
    request.windowDuration = CMTime(seconds: 1.0, preferredTimescale: 48000)
    request.overlapFactor = 0.5
    let window = CMTimeGetSeconds(request.windowDuration)
    guard window.isFinite, window <= 2.0 else { throw NSError(domain: "MascotAudio", code: 3, userInfo: [NSLocalizedDescriptionKey: "No short Sound Analysis window supported"]) }
    guard let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: sampleRate, channels: 1, interleaved: false) else { throw NSError(domain: "MascotAudio", code: 4) }
    let analyzer = SNAudioStreamAnalyzer(format: format)
    let observer = Observer()
    try analyzer.add(request, withObserver: observer)
    emit(["kind": "ready", "window": window, "hop": window * 0.5, "labels": supported.sorted()])
    var framePosition: AVAudioFramePosition = 0
    while let bytes = try readExactly(4) {
        let header = Array(bytes)
        let n = Int(UInt32(header[0]) | UInt32(header[1]) << 8 | UInt32(header[2]) << 16 | UInt32(header[3]) << 24)
        guard n > 0, n <= 44100, let pcm = try readExactly(n * 2), let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(n)), let channel = buffer.floatChannelData?[0] else {
            throw NSError(domain: "MascotAudio", code: 5, userInfo: [NSLocalizedDescriptionKey: "Invalid PCM packet"])
        }
        buffer.frameLength = AVAudioFrameCount(n)
        pcm.withUnsafeBytes { raw in
            let samples = raw.bindMemory(to: UInt8.self)
            for i in 0..<n {
                let bits = UInt16(samples[2*i]) | UInt16(samples[2*i+1]) << 8
                channel[i] = Float(Int16(bitPattern: bits)) / 32768.0
            }
        }
        analyzer.analyze(buffer, atAudioFramePosition: framePosition)
        framePosition += AVAudioFramePosition(n)
    }
    analyzer.completeAnalysis()
    _ = observer.completion.wait(timeout: .now() + 3)
}
do { try run() } catch { emit(["kind": "error", "error": error.localizedDescription]); exit(1) }
