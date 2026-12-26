using System.Collections.Generic;

namespace VoiceSubSepInstaller
{
    // Rebuild the bootstrap whenever the pinned release assets change.
    internal static class ReleaseConfig
    {
        internal const string Version = "0.5.0";
        internal const string ReleaseUrl = "https://github.com/LiveTrack-X/VOICESUBSEP/releases/tag/v0.5.0";
        private const string BaseUrl = "https://github.com/LiveTrack-X/VOICESUBSEP/releases/download/v0.5.0/";
        internal static readonly Asset Installer = File("VOICESUBSEP-0.5.0-Offline-Setup-x64.exe", 1045592L, "40f1f084e9420f98cf72e22e3ba516df4776d9f2d7eda0cfa1b1626bb9fbc23d");
        internal static readonly Asset Payload = File("voicesubsep-0.5.0-x64.nsis.7z", 2400492414L, "70c7fb4b2a4011d7145dcb26b08583e3df2663616d2cedf26c6d716fcf8ceb7a");
        internal static readonly IList<Asset> Parts = new List<Asset> {
            File("voicesubsep-0.5.0-x64.nsis.7z.part001", 1073741824L, "bbb12de64bbd7f20cabf7bebc7961f58cae63ad0e4ebf6fd5bbce6a1c95a5acf"),
            File("voicesubsep-0.5.0-x64.nsis.7z.part002", 1073741824L, "38fdb24b98b3a842dc9a66d0078e242b1b6b2dd49774334382f2e1cd56bd1c96"),
            File("voicesubsep-0.5.0-x64.nsis.7z.part003", 253008766L, "fc11986be32397622cc75338b727f9ad91fd9f3e6fae50ff723c7119c6308741")
        };
        private static Asset File(string name, long size, string hash)
        {
            return new Asset { Name = name, Size = size, Sha256 = hash, ApiUrl = BaseUrl + name };
        }
    }
}
