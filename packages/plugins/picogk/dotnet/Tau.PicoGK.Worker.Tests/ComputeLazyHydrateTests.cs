using System.Numerics;
using System.Text.Json;
using System.Text.Json.Nodes;
using PicoGK;
using Xunit;
namespace Tau.PicoGK.Worker.Tests;
public sealed partial class WorkerTests
{
    private const string LazyProducerCanonical="{\"id\":\"picogk\",\"implementationAssets\":[],\"version\":\"lazy-hydrate\"}";
    private const string LazyEnvironmentCanonical="{\"arithmetic\":\"float32-ordered\"}";
    private static JsonObject LazyIdentity()=>new(){["version"]=1,["generation"]=1,["producer"]=JsonNode.Parse(LazyProducerCanonical),["environment"]=JsonNode.Parse(LazyEnvironmentCanonical),
        ["producerCanonical"]=LazyProducerCanonical,["environmentCanonical"]=LazyEnvironmentCanonical,["records"]=new JsonArray()};
    private (ComputeWorkerSession Session,string Directory) LazySession(JsonObject preload,ComputeWorkerResidency residency,IEnumerable<(string Name,byte[] Bytes)>? files=null,ulong maxNative=268435456)
    {
        var directory=Path.Combine(root,"compute-"+Guid.NewGuid());Directory.CreateDirectory(directory);
        foreach(var (name,bytes) in files??[])File.WriteAllBytes(Path.Combine(directory,name),bytes);
        File.WriteAllText(Path.Combine(directory,"preload.json"),preload.ToJsonString());
        var request=LazyIdentity();request.Remove("version");request.Remove("records");
        request["preloadManifest"]=Path.Combine(directory,"preload.json");request["resultManifest"]=Path.Combine(directory,"result.json");request["maxEncodedBytes"]=268435456;request["maxNativeBytes"]=maxNative;request["maxEntries"]=4096;
        return(new ComputeWorkerSession(JsonSerializer.SerializeToElement(request),root,default,residency),directory);
    }
    private static (float Volume,BBox3 Bounds) LazySphere(Library library,bool offset)
    {
        using var sphere=Voxels.voxSphere(library,Vector3.Zero,24f);
        if(!offset){sphere.CalculateProperties(out var volume,out var bounds);return(volume,bounds);}
        using var grown=sphere.voxOffset(2f);grown.CalculateProperties(out var grownVolume,out var grownBounds);return(grownVolume,grownBounds);
    }
    // A cold sphere-then-offset build: its result manifest and record files, written by a session over `residency`.
    private (JsonObject Result,(string Name,byte[] Bytes)[] Files,(float,BBox3) Sphere,(float,BBox3) Offset) LazyCold(ComputeWorkerResidency residency)
    {
        var (cold,directory)=LazySession(LazyIdentity(),residency);(float,BBox3) sphere,offset;
        using(var library=new Library(.5f)){using var run=cold.Attach(library);offset=LazySphere(library,true);cold.WriteSuccessful(run.EncodeSuccessful());}
        using(var library=new Library(.5f))sphere=LazySphere(library,false);
        var result=JsonNode.Parse(File.ReadAllText(Path.Combine(directory,"result.json")))!.AsObject();
        var files=result["records"]!.AsArray().Select(record=>record!["filename"]!.GetValue<string>()).Select(name=>(name,File.ReadAllBytes(Path.Combine(directory,name)))).ToArray();
        return(result,files,sphere,offset);
    }
    private static JsonObject LazyPreload(JsonObject result,string? session=null)
    {
        var preload=LazyIdentity();preload["records"]=result["records"]!.DeepClone();if(session is not null)preload["session"]=session;return preload;
    }

    [Fact]
    public void HydrateDecodesOnlyTheRecordsTheProgramLooksUp()
    {
        var residency=new ComputeWorkerResidency();var cold=LazyCold(residency);
        Assert.Equal(2,cold.Result["records"]!.AsArray().Count);
        var (warm,_)=LazySession(LazyPreload(cold.Result),new ComputeWorkerResidency(),cold.Files);
        using(var library=new Library(.5f)){
            using var run=warm.Attach(library);
            // Both records are registered; the sphere-only program looks up the sphere, so the offset is never decoded.
            Assert.Equal(2L,run.Hydrated);Assert.Equal(0L,run.Materialized);
            Assert.Equal(cold.Sphere,LazySphere(library,false));
            Assert.Equal(1L,run.Hits);Assert.Equal(1L,run.Materialized);Assert.Equal(0L,run.Bypasses);
            // The unread record still holds its reservation until export releases it.
            Assert.Empty(run.EncodeSuccessful());
        }
        var (again,_)=LazySession(LazyPreload(cold.Result),new ComputeWorkerResidency(),cold.Files);
        using(var library=new Library(.5f)){
            using var run=again.Attach(library);
            // The sphere hits, and its action identity keys the offset, which hits too.
            Assert.Equal(cold.Offset,LazySphere(library,true));
            Assert.Equal(2L,run.Hits);Assert.Equal(2L,run.Materialized);
        }
    }

    [Fact]
    public void HydratedRecordThatFailsValidationOnLookupMissesAndRunsNatively()
    {
        var residency=new ComputeWorkerResidency();var cold=LazyCold(residency);
        using var result=JsonDocument.Parse(cold.Result.ToJsonString());
        var records=result.RootElement.GetProperty("records").EnumerateArray().Select(record=>new TauComputeWarmRecord(record.GetProperty("canonicalAction").GetString()!,record.GetProperty("actionDigest").GetString()!,
            record.GetProperty("contentDigest").GetString()!,cold.Files.Single(file=>file.Name==record.GetProperty("filename").GetString()).Bytes,record.GetProperty("nativeBytes").GetUInt64(),
            record.GetProperty("action").GetProperty("codec").GetProperty("id").GetString()!)).ToArray();
        var options=new TauComputeRunOptions(1,268435456,268435456,4096,1,TauComputeActionKeys.FromFragments(LazyProducerCanonical,LazyEnvironmentCanonical,
            JsonSerializer.SerializeToElement(JsonNode.Parse(LazyProducerCanonical)),JsonSerializer.SerializeToElement(JsonNode.Parse(LazyEnvironmentCanonical))),()=>true,
            TauComputeActionKeys.IdentityCharge(LazyProducerCanonical,LazyEnvironmentCanonical));
        // Unverified records are checked on lookup: a wrong content digest drops the record, which then misses.
        using(var library=new Library(.5f)){
            using var run=new TauComputeRun(library,options);run.Hydrate(records.Select(record=>record with{ContentDigest="sha256:"+new string('0',64)}).ToArray());library.TauComputeReuse=run;
            Assert.Equal(2L,run.Hydrated);
            Assert.Equal(cold.Offset,LazySphere(library,true));
            Assert.Equal(0L,run.Hits);Assert.Equal(0L,run.Materialized);Assert.True(run.Bypasses>=2);
            library.TauComputeReuse=null;
        }
        // Unverified but intact records are checked on lookup and then hit; an envelope too short to read is never registered.
        using(var library=new Library(.5f)){
            using var run=new TauComputeRun(library,options);
            run.Hydrate([..records,records[0] with{ActionDigest="sha256:"+new string('1',64),Bytes=new byte[8]}]);library.TauComputeReuse=run;
            Assert.Equal(2L,run.Hydrated);Assert.Equal(1L,run.Bypasses);
            Assert.Equal(cold.Offset,LazySphere(library,true));
            Assert.Equal(2L,run.Hits);Assert.Equal(2L,run.Materialized);
            // A layout lookup that finds no record is a miss, not an empty layout.
            Assert.Null(run.LookupLayout(new("mesh.normals",ComputeLayoutCodec.Arguments(Matrix4x4.Identity,Matrix4x4.Identity)),3,()=>"sha256:"+new string('2',64),out var ticket));Assert.NotNull(ticket);
            library.TauComputeReuse=null;
        }
        // A verified record whose body fails to decode is dropped on its first lookup, which misses and runs natively.
        using(var library=new Library(.5f)){
            using var run=new TauComputeRun(library,options);
            run.Hydrate(records.Select(record=>record with{Verified=new(record.Bytes.AsMemory(64,32),record.NativeBytes)}).ToArray());library.TauComputeReuse=run;
            Assert.Equal(2L,run.Hydrated);
            Assert.Equal(cold.Offset,LazySphere(library,true));
            Assert.Equal(0L,run.Hits);Assert.Equal(0L,run.Materialized);Assert.True(run.Bypasses>=1);
            library.TauComputeReuse=null;
        }
    }

    [Fact]
    public void PreloadResolvesHeldRecordsByReferenceAndReportsTheOnesItCannot()
    {
        var residency=new ComputeWorkerResidency();var cold=LazyCold(residency);
        // The cold session's results are held: a preload naming the session may omit every file.
        Assert.Equal(2,residency.Count);
        var (warm,warmDirectory)=LazySession(LazyPreload(cold.Result,residency.Session),residency);
        using(var library=new Library(.5f)){using var run=warm.Attach(library);Assert.Equal(cold.Offset,LazySphere(library,true));Assert.Equal(2L,run.Hits);
            warm.WriteSuccessful(run.EncodeSuccessful());}
        var warmResult=JsonNode.Parse(File.ReadAllText(Path.Combine(warmDirectory,"result.json")))!.AsObject();
        Assert.Equal(residency.Session,warmResult["session"]!.GetValue<string>());Assert.Empty(warmResult["unresolved"]!.AsArray());
        Assert.Equal(2,residency.Count);
        // Another session's references cannot be resolved here: they are reported and the build runs without them.
        var (foreign,foreignDirectory)=LazySession(LazyPreload(cold.Result,Guid.NewGuid().ToString("D")),residency);
        using(var library=new Library(.5f)){using var run=foreign.Attach(library);Assert.Equal(0L,run.Hydrated);Assert.Equal(cold.Offset,LazySphere(library,true));Assert.Equal(0L,run.Hits);
            foreign.WriteSuccessful(run.EncodeSuccessful());}
        var foreignResult=JsonNode.Parse(File.ReadAllText(Path.Combine(foreignDirectory,"result.json")))!.AsObject();
        Assert.Equal(cold.Result["records"]!.AsArray().Select(record=>record!["actionDigest"]!.GetValue<string>()).Order(),foreignResult["unresolved"]!.AsArray().Select(digest=>digest!.GetValue<string>()).Order());
        // That build's own results are held again, so a preload naming this session resolves them.
        Assert.Equal(2,residency.Count);
        // A record whose file is present is read and validated even when the preload names the session.
        var (present,_)=LazySession(LazyPreload(cold.Result,residency.Session),residency,cold.Files.Take(1));
        using(var library=new Library(.5f)){using var run=present.Attach(library);Assert.Equal(2L,run.Hydrated);}
        // Held records are reused only under the limits they were validated with.
        var (limits,limitsDirectory)=LazySession(LazyPreload(cold.Result,residency.Session),residency,maxNative:268435455);
        using(var library=new Library(.5f)){using var run=limits.Attach(library);Assert.Equal(0L,run.Hydrated);limits.WriteSuccessful(run.EncodeSuccessful());}
        Assert.Equal(2,JsonNode.Parse(File.ReadAllText(Path.Combine(limitsDirectory,"result.json")))!["unresolved"]!.AsArray().Count);
        Assert.Equal(0,residency.Count);
        // A result manifest's shape is a valid preload; a malformed session or unresolved list is refused and forgets the held set.
        LazySession(LazyPreload(cold.Result,residency.Session),residency,cold.Files);Assert.Equal(2,residency.Count);
        var withUnresolved=LazyPreload(cold.Result);withUnresolved["unresolved"]=new JsonArray(cold.Result["records"]![0]!["actionDigest"]!.GetValue<string>());
        using(var library=new Library(.5f)){using var run=LazySession(withUnresolved,residency,cold.Files).Session.Attach(library);Assert.Equal(2L,run.Hydrated);}
        var badSession=LazyPreload(cold.Result,"not-a-session");Assert.Throws<ArgumentException>(()=>LazySession(badSession,residency,cold.Files));Assert.Equal(0,residency.Count);
        var badList=LazyPreload(cold.Result);badList["unresolved"]=new JsonArray("not-a-digest");Assert.Throws<ArgumentException>(()=>LazySession(badList,residency,cold.Files));
        var badKind=LazyPreload(cold.Result);badKind["unresolved"]="sha256:"+new string('0',64);Assert.Throws<ArgumentException>(()=>LazySession(badKind,residency,cold.Files));
        // A held record's manifest size and charge are still checked.
        LazySession(LazyPreload(cold.Result),residency,cold.Files);
        var resized=LazyPreload(cold.Result,residency.Session);resized["records"]![0]!["size"]=resized["records"]![0]!["size"]!.GetValue<long>()+1;
        Assert.Throws<ArgumentException>(()=>LazySession(resized,residency));
        LazySession(LazyPreload(cold.Result),residency,cold.Files);
        var overcharged=LazyPreload(cold.Result,residency.Session);
        overcharged["records"]![0]!["nativeBytes"]=System.Buffers.Binary.BinaryPrimitives.ReadUInt64LittleEndian(cold.Files.Single(file=>file.Name==overcharged["records"]![0]!["filename"]!.GetValue<string>()).Bytes.AsSpan(24))+1;
        Assert.Throws<ArgumentException>(()=>LazySession(overcharged,residency));
        residency.Clear();Assert.Equal(0,residency.Count);
    }
}
