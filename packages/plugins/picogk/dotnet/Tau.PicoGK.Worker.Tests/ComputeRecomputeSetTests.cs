using System.Text.Json;
using System.Text.Json.Nodes;
using Xunit;
namespace Tau.PicoGK.Worker.Tests;
public sealed partial class WorkerTests
{
    // The voxel operations a build's result manifest records: the ones it ran natively and stored, as operation and radius.
    private static string[] RecomputedVoxels(JsonObject result)=>result["records"]!.AsArray().Select(record=>record!["action"]!)
        .Where(action=>action["operation"]!.GetValue<string>().StartsWith("voxels.",StringComparison.Ordinal))
        .Select(action=>action["operation"]!.GetValue<string>()+(action["arguments"]!["radius"] is {} radius?"@"+BitConverter.UInt32BitsToSingle(Convert.ToUInt32(radius.GetValue<string>(),16)):""))
        .Order(StringComparer.Ordinal).ToArray();

    // D7 on the boolean-shell example at the shipped budgets (256 MiB encoded and native, 4,096 entries): an edit that leaves
    // a feature untouched never recomputes it. Each warm build preloads the cold build's records, as the host does.
    [Fact]
    public void EditToOneFeatureOfTheBooleanShellRecomputesOnlyThatFeature()
    {
        var example=Path.GetFullPath(Path.Combine(Environment.GetEnvironmentVariable("TAU_PICOGK_COMPATIBILITY_FIXTURE")!,"../../../../../../libs/tau-examples/src/kernels/picogk/boolean-shell/main.cs"));
        var source=File.ReadAllText(example);
        var workspace=Path.Combine(root,"model");Directory.CreateDirectory(workspace);
        var probe=Path.Combine(root,"hits.txt");
        // The scratch copy reports the run's hit count once the model's voxel work is done; the probe reads and changes nothing.
        const string shown="Library.oViewer().Add(shell);";
        Assert.Equal(1,source.Split(shown).Length-1);
        string Probed(string text)=>text.Replace(shown,shown+" System.IO.File.WriteAllText("+JsonSerializer.Serialize(probe)+
            ", System.Convert.ToString(typeof(Library).GetProperty(\"TauComputeReuse\", (System.Reflection.BindingFlags)60)!.GetValue(Library.oLibrary()) is {} run ? run.GetType().GetField(\"Hits\", (System.Reflection.BindingFlags)60)!.GetValue(run) : -1));",StringComparison.Ordinal);
        string Edited(string from,string to){Assert.Equal(1,source.Split(from).Length-1);return source.Replace(from,to,StringComparison.Ordinal);}
        var arguments=new[]{"--workspace",workspace,"--artifacts",root,"--parent-pid",Environment.ProcessId.ToString()};
        (JsonObject Result,long Hits,string Directory) Build(string text,JsonObject? preload,string? from)
        {
            File.WriteAllText(Path.Combine(workspace,"main.cs"),Probed(text));File.Delete(probe);
            var directory=Path.Combine(root,"compute-"+Guid.NewGuid());Directory.CreateDirectory(directory);
            var manifest=preload?.DeepClone().AsObject()??LazyIdentity();manifest.Remove("session");manifest.Remove("unresolved");
            foreach(var record in manifest["records"]!.AsArray()){var name=record!["filename"]!.GetValue<string>();File.Copy(Path.Combine(from!,name),Path.Combine(directory,name));}
            File.WriteAllText(Path.Combine(directory,"preload.json"),manifest.ToJsonString());
            var request=LazyIdentity();request.Remove("version");request.Remove("records");
            request["preloadManifest"]=Path.Combine(directory,"preload.json");request["resultManifest"]=Path.Combine(directory,"result.json");
            request["maxEncodedBytes"]=268435456;request["maxNativeBytes"]=268435456;request["maxEntries"]=4096;
            var output=Run(arguments,"{\"protocolVersion\":8,\"requestId\":\"d7\",\"method\":\"build\",\"params\":{\"entryPath\":\"main.cs\",\"parameters\":{},\"computeReuse\":"+request.ToJsonString()+"}}\n");
            var response=JsonNode.Parse(output.Split('\n',StringSplitOptions.RemoveEmptyEntries).Last())!;
            Assert.True(response["result"]?["computeReuseManifest"] is not null,output);
            return(JsonNode.Parse(File.ReadAllText(Path.Combine(directory,"result.json")))!.AsObject(),long.Parse(File.ReadAllText(probe)),directory);
        }
        // Cold: all three voxel operations run and are stored.
        var cold=Build(source,null,null);
        Assert.Equal(0L,cold.Hits);
        Assert.Equal(new[]{"voxels.difference","voxels.sphere@20","voxels.sphere@24"},RecomputedVoxels(cold.Result));
        // A colour edit changes no geometry: both spheres and the difference hit, and no voxel operation is recomputed.
        var colour=Build(Edited("\"ef9f27\"","\"2f9fef\""),cold.Result,cold.Directory);
        Assert.Equal(3L,colour.Hits);Assert.Empty(RecomputedVoxels(colour.Result));
        // The inner radius 20 -> 19: the outer sphere is untouched and hits; the inner sphere and the difference recompute.
        var inner=Build(Edited("Voxels.voxSphere(Vector3.Zero, 20.0f)","Voxels.voxSphere(Vector3.Zero, 19.0f)"),cold.Result,cold.Directory);
        Assert.Equal(1L,inner.Hits);
        Assert.Equal(new[]{"voxels.difference","voxels.sphere@19"},RecomputedVoxels(inner.Result));
    }
}
