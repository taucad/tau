# P5-MEM3: the re-price lane's worker timing lines, plus the compute limits each build's request carried (maxNative,
# maxEncoded) and the worker working set before the build (ws0). Measurement only; applied uncommitted to the tree.
import sys
W=sys.argv[1]+'/packages/plugins/picogk/dotnet/Tau.PicoGK.Worker/'
def edit(p,pairs):
    s=open(p).read()
    for a,b in pairs:
        assert s.count(a)==1,(p,a); s=s.replace(a,b)
    open(p,'w').write(s)
edit(W+'HostedLibraryHost.cs',[
("            library = new Library(fVoxelSizeMM);\n","            var spikeLibrary = Stopwatch.StartNew();\n            library = new Library(fVoxelSizeMM);\n            spikeLibrary.Stop();\n"),
("            reuse = compute?.Attach(library);\n","            var spikeAttach = Stopwatch.StartNew();\n            reuse = compute?.Attach(library);\n            spikeAttach.Stop();spikeLibraryMs=spikeLibrary.Elapsed.TotalMilliseconds;spikeAttachMs=spikeAttach.Elapsed.TotalMilliseconds;\n"),
("            var computeRecords = reuse?.EncodeSuccessful();\n","            var spikeEncode = Stopwatch.StartNew();\n            var computeRecords = reuse?.EncodeSuccessful();\n            spikeEncode.Stop();\n            Console.Error.WriteLine($\"[p5] sg5run libraryMs={spikeLibraryMs:F2} attachMs={spikeAttachMs:F2} hydrated={reuse?.Hydrated??-1} used={reuse?.Materialized??-1} encodeMs={spikeEncode.Elapsed.TotalMilliseconds:F2} encoded={computeRecords?.Count??-1}\");\n"),
("        var initialize = Stopwatch.StartNew();\n","        var initialize = Stopwatch.StartNew();\n        double spikeLibraryMs=0,spikeAttachMs=0;\n"),
])
edit(W+'Program.cs',[
("""                    try{compute=new ComputeWorkerSession(computeRequest,arguments.Artifacts,cancellation,ComputeWorkerResidency.Process);}
                    catch(Exception error) when(ComputeWorkerSession.IsDisposableFailure(error)){ComputeWorkerSession.ReportBypass("preload",error);}""","""                    var spikeSession=Stopwatch.StartNew();
                    try{compute=new ComputeWorkerSession(computeRequest,arguments.Artifacts,cancellation,ComputeWorkerResidency.Process);}
                    catch(Exception error) when(ComputeWorkerSession.IsDisposableFailure(error)){ComputeWorkerSession.ReportBypass("preload",error);}
                    finally{Console.Error.WriteLine($"[p5] sg5session ms={spikeSession.Elapsed.TotalMilliseconds:F2} ok={(compute is not null?1:0)} held={ComputeWorkerResidency.Process.Count} maxNative={(computeRequest.TryGetProperty(\"maxNativeBytes\",out var spikeN)?spikeN.ToString():\"-1\")} maxEncoded={(computeRequest.TryGetProperty(\"maxEncodedBytes\",out var spikeE)?spikeE.ToString():\"-1\")} ws0={Environment.WorkingSet}");}"""),
("""                    try{result=result with{ComputeReuseManifest=compute.WriteSuccessful(computeRecords)};}
                    catch(Exception error) when(ComputeWorkerSession.IsDisposableFailure(error)){ComputeWorkerSession.ReportBypass("publication",error);}""","""                    var spikeWrite=Stopwatch.StartNew();
                    try{result=result with{ComputeReuseManifest=compute.WriteSuccessful(computeRecords)};}
                    catch(Exception error) when(ComputeWorkerSession.IsDisposableFailure(error)){ComputeWorkerSession.ReportBypass("publication",error);}
                    finally{Console.Error.WriteLine($"[p5] sg5write ms={spikeWrite.Elapsed.TotalMilliseconds:F2} records={computeRecords.Count}");}"""),
])
