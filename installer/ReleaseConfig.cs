using System.Collections.Generic;

namespace VoiceSubSepInstaller
{
    // Rebuild the bootstrap whenever the pinned release assets change.
    internal static class ReleaseConfig
    {
        internal const string Version = "0.3.8";
        internal const string ReleaseUrl = "https://github.com/LiveTrack-X/VOICESUBSEP/releases/tag/v0.3.8";
        private const string BaseUrl = "https://github.com/LiveTrack-X/VOICESUBSEP/releases/download/v0.3.8/";
        internal static readonly Asset Installer = File("VOICESUBSEP-0.3.8-Offline-Setup-x64.exe", 1045613L, "ec12d29d62641ecdcf7fe43b4a60519c0bacf82c89c5dd39d2a245aea776175b");
        internal static readonly Asset Payload = File("voicesubsep-0.3.8-x64.nsis.7z", 2400449263L, "ae6f224c8914fa43f21a28b0cdaf97b5d9382e49e7399709e4fd605e52e3086d");
        internal static readonly IList<Asset> Parts = new List<Asset> {
            File("voicesubsep-0.3.8-x64.nsis.7z.part001", 1073741824L, "31fb7e96a6abe7c5f2b33686f2e65e50a00c99904a007013dca0f0fc42c47535"),
            File("voicesubsep-0.3.8-x64.nsis.7z.part002", 1073741824L, "6696e6d534147048199fdbff097acfc0a2fbd2bd1651a7a354881821129c40b1"),
            File("voicesubsep-0.3.8-x64.nsis.7z.part003", 252965615L, "8df3b5c5003df165ec0982d964b15c983f8bf929016226133c8688f6766d8aee")
        };
        private static Asset File(string name, long size, string hash)
        {
            return new Asset { Name = name, Size = size, Sha256 = hash, ApiUrl = BaseUrl + name };
        }
    }
}
