using System.Collections.Generic;

namespace VoiceSubSepInstaller
{
    // Pinned to the v0.3.5 assets; changes require rebuilding the bootstrap.
    internal static class ReleaseConfig
    {
        internal const string Version = "0.3.7";
        internal const string ReleaseUrl = "https://github.com/LiveTrack-X/VOICESUBSEP/releases/tag/v0.3.7";
        private const string BaseUrl = "https://github.com/LiveTrack-X/VOICESUBSEP/releases/download/v0.3.7/";
        internal static readonly Asset Installer = File("VOICESUBSEP-0.3.7-Offline-Setup-x64.exe", 1045619L, "7cdf2d2c3058e266e513f7f62767b702ffb90de568a84260f4ae39dd9b837b73");
        internal static readonly Asset Payload = File("voicesubsep-0.3.7-x64.nsis.7z", 2424891661L, "1638bbc84664296f47123b5c569cc4f31008e6dbebee0d30bb2ad660eb856632");
        internal static readonly IList<Asset> Parts = new List<Asset> {
            File("voicesubsep-0.3.7-x64.nsis.7z.part001", 1073741824L, "086d0dc1c555d858ad6f817922eb8af29759c3637682ee2c71943d6e54ddcdf7"),
            File("voicesubsep-0.3.7-x64.nsis.7z.part002", 1073741824L, "b0f76314311687e2b2f8ecdb778fd1564ddc5e5d99adc8e68edb24fbfede1579"),
            File("voicesubsep-0.3.7-x64.nsis.7z.part003", 277408013L, "963c8e2470b65b7e404f22f84f64af321bcae4a091d86b71a16e8efd3e01a096")
        };
        private static Asset File(string name, long size, string hash)
        {
            return new Asset { Name = name, Size = size, Sha256 = hash, ApiUrl = BaseUrl + name };
        }
    }
}
