using System.Text.Json;
using System.Text.Json.Nodes;
using PicoGK;
using Xunit;
namespace Tau.PicoGK.Worker.Tests;
public sealed partial class WorkerTests
{
    private static TauComputeWarmRecord HeldRecord(char digest,int size)=>new("{}","sha256:"+new string(digest,64),"sha256:"+new string('0',64),new byte[size],0,"picogk.bool");

    [Fact]
    public void HeldSetStaysWithinTheEncodedBudgetEvictingTheOldestRecordsFirst()
    {
        var residency=new ComputeWorkerResidency();
        residency.Replace("context",100,[HeldRecord('a',40),HeldRecord('b',40)]);
        Assert.Equal((2,80UL),(residency.Count,residency.Bytes));
        // A result that would pass the budget evicts the oldest held record, not the newer ones.
        residency.Add("context",HeldRecord('c',40));
        Assert.Equal((2,80UL),(residency.Count,residency.Bytes));
        Assert.Null(residency.Find("context","sha256:"+new string('a',64),"sha256:"+new string('0',64),"{}","picogk.bool"));
        Assert.NotNull(residency.Find("context","sha256:"+new string('b',64),"sha256:"+new string('0',64),"{}","picogk.bool"));
        // A record already held keeps its place, so it is still the oldest.
        residency.Add("context",HeldRecord('b',30));Assert.Equal((2,70UL),(residency.Count,residency.Bytes));
        residency.Add("context",HeldRecord('d',40));Assert.Equal((2,80UL),(residency.Count,residency.Bytes));
        Assert.Null(residency.Find("context","sha256:"+new string('b',64),"sha256:"+new string('0',64),"{}","picogk.bool"));
        // A record under other limits is not added; one larger than the budget leaves nothing held.
        residency.Add("other",HeldRecord('e',10));Assert.Equal(2,residency.Count);
        residency.Add("context",HeldRecord('f',101));Assert.Equal((0,0UL),(residency.Count,residency.Bytes));
        residency.Replace("context",100,[HeldRecord('a',40)]);
        residency.Clear();Assert.Equal((0,0UL),(residency.Count,residency.Bytes));
    }

    [Fact]
    public void HeldSetSurvivesOnlyABuildThatDeliversAComputeResult()
    {
        var residency=new ComputeWorkerResidency();
        residency.Replace("context",100,[HeldRecord('a',40)]);
        using(residency.Scope()){}
        Assert.Equal(0,residency.Count);
        residency.Replace("context",100,[HeldRecord('a',40)]);
        using(var held=residency.Scope())held.Keep();
        Assert.Equal(1,residency.Count);
    }

    // A build frame over main.cs, with a cold compute request of its own when `compute` is set.
    private string HeldBuildFrame(string id,bool compute,string parameters)
    {
        var reuse="";
        if(compute) {
            var directory=Path.Combine(root,"compute-"+Guid.NewGuid());Directory.CreateDirectory(directory);
            File.WriteAllText(Path.Combine(directory,"preload.json"),LazyIdentity().ToJsonString());
            var request=LazyIdentity();request.Remove("version");request.Remove("records");
            request["preloadManifest"]=Path.Combine(directory,"preload.json");request["resultManifest"]=Path.Combine(directory,"result.json");
            request["maxEncodedBytes"]=268435456;request["maxNativeBytes"]=268435456;request["maxEntries"]=4096;
            reuse=",\"computeReuse\":"+request.ToJsonString();
        }
        return "{\"protocolVersion\":8,\"requestId\":\""+id+"\",\"method\":\"build\",\"params\":{\"entryPath\":\"main.cs\",\"parameters\":"+parameters+reuse+"}}";
    }

    [Fact]
    public void WorkerClearsItsHeldRecordsAfterAFailedCancelledOrComputeOffBuild()
    {
        Write("main.cs","""
using System.ComponentModel.DataAnnotations;
using System.IO;
using System.Numerics;
using System.Threading;
using PicoGK;

Library.Go(0.5f, () =>
{
    using var sphere = Voxels.voxSphere(Library.oLibrary(), Vector3.Zero, 24f);
    if (Params.Fail) throw new System.InvalidOperationException("Held-set fixture failure.");
    var viewer = Library.oViewer();
    for (var index = 0; index < Params.Iterations; index++)
    {
        File.WriteAllText(Params.SentinelPath, "running");
        viewer.SetGroupMaterial(0, "4f7dd9", 0.2f, 0.7f);
        Thread.Sleep(50);
    }
    viewer.Add(sphere);
});

public static class Params
{
    public static bool Fail { get; set; } = false;
    [Range(0, 1000)] public static int Iterations { get; set; } = 0;
    public static string SentinelPath { get; set; } = "";
}
""");
        var arguments=new[]{"--workspace",root,"--artifacts",root,"--parent-pid",Environment.ProcessId.ToString()};
        var held=ComputeWorkerResidency.Process;
        JsonObject Response(string output)=>JsonNode.Parse(output.Split('\n',StringSplitOptions.RemoveEmptyEntries).Last())!.AsObject();
        void Delivered(){var output=Run(arguments,HeldBuildFrame("held",true,"{}")+"\n");Assert.True(Response(output)["result"]?["computeReuseManifest"] is not null,output);Assert.True(held.Count>0);}
        // A build that delivers a compute result keeps its records; a build without compute reuse drops them.
        Delivered();
        Assert.NotNull(Response(Run(arguments,HeldBuildFrame("off",false,"{}")+"\n"))["result"]);
        Assert.Equal(0,held.Count);
        // A failed build drops them.
        Delivered();
        Assert.NotNull(Response(Run(arguments,HeldBuildFrame("failed",true,"{\"Fail\":true}")+"\n"))["error"]);
        Assert.Equal(0,held.Count);
        // A cancelled build drops them: the cancel is held back until the model is running.
        Delivered();
        var sentinel=Path.Combine(root,"held-running.txt");
        var frames=new[]{HeldBuildFrame("cancelled",true,"{\"Iterations\":100,\"SentinelPath\":"+JsonSerializer.Serialize(sentinel)+"}"),"{\"protocolVersion\":8,\"requestId\":\"cancelled\",\"method\":\"cancel\"}"};
        var output=new StringWriter();
        Assert.Equal(0,Program.Run(arguments,new GatedReader(frames,1,sentinel),output,new StringWriter()));
        Assert.Equal("CS_TAU_CANCELLED",Response(output.ToString())["error"]!["issues"]![0]!["code"]!.GetValue<string>());
        Assert.Equal(0,held.Count);
    }
}
