using System.Collections.Generic;

namespace VoiceSubSepInstaller
{
    // Rebuild the bootstrap whenever the pinned release assets change.
    internal static class ReleaseConfig
    {
        internal const string Version = "0.5.1";
        internal const string ReleaseUrl = "https://github.com/LiveTrack-X/VOICESUBSEP/releases/tag/v0.5.1";
        private const string BaseUrl = "https://github.com/LiveTrack-X/VOICESUBSEP/releases/download/v0.5.1/";
        internal static readonly Asset Installer = File("VOICESUBSEP-0.5.1-Offline-Setup-x64.exe", 1045701L, "385327fd916562259a783ac3be09dfe318b89e07434b2aceb8bef9c591ab01d7");
        internal static readonly Asset Payload = File("voicesubsep-0.5.1-x64.nsis.7z", 2400673274L, "d7bf6cd597acf462ac02668dcbe235c4787d463397216f7c601cd8c10dcd47ce");
        internal static readonly IList<Asset> Parts = new List<Asset> {
            File("voicesubsep-0.5.1-x64.nsis.7z.part001", 1073741824L, "e738f38aa62eb2f59525c5aff294db9526aa36c1c4f2a00f7247ea02ac820796"),
            File("voicesubsep-0.5.1-x64.nsis.7z.part002", 1073741824L, "71275ad53bbe31e10e967aa5c8e7625f64cd73a78b5c8ae6d74e3645f8fd244e"),
            File("voicesubsep-0.5.1-x64.nsis.7z.part003", 253189626L, "3ab0449cf5e6510d0507533a849d93fe02c32d95a5425f1bce0a7e9285dd3449")
        };
        private static Asset File(string name, long size, string hash)
        {
            return new Asset { Name = name, Size = size, Sha256 = hash, ApiUrl = BaseUrl + name };
        }
    }
}
