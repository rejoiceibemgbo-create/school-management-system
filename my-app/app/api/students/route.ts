
import { NextRequest, NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { verifySessionToken } from '@/lib/auth-session';

const SCHOOL_ID = 'sch_happy_home';

const ALLOWED_ACCESS_ROLES = [
  'super_admin',
  'school_admin',
  'head_teacher',
  'class_teacher',
];

function formatStudent(student: any, className = '') {
  return {
    id: student.id,
    schoolId: student.school_id,
    admissionNumber: student.admission_number,
    firstName: student.first_name,
    lastName: student.last_name,
    middleName: student.middle_name,
    gender: student.gender,
    dateOfBirth: student.date_of_birth,
    classId: student.class_id,
    className,
    photoUrl: student.photo_url,
    parentName: student.parent_name,
    parentPhone: student.parent_phone,
    parentEmail: student.parent_email,
    homeAddress: student.home_address,
    admissionDate: student.admission_date,
    status: student.status,
    createdAt: student.created_at,
    updatedAt: student.updated_at,
  };
}

async function getRequester(request: NextRequest) {
  const token = request.cookies.get('school_session')?.value;

  if (!token) return null;

  const session = verifySessionToken(token);

  if (!session || session.schoolId !== SCHOOL_ID) {
    return null;
  }

  const { data: user, error } = await supabase
    .from('users')
    .select('id, school_id, status, role, full_name, assigned_class_id')
    .eq('id', session.userId)
    .eq('school_id', SCHOOL_ID)
    .maybeSingle();

  if (error || !user || user.status !== 'active') {
    return null;
  }

  if (!ALLOWED_ACCESS_ROLES.includes(user.role)) {
    return null;
  }

  let assignedClassIds: string[] = [];

  if (user.role === 'class_teacher') {
    const { data: assignments, error: assignmentError } = await supabase
      .from('teacher_class_assignments')
      .select('class_id')
      .eq('school_id', SCHOOL_ID)
      .eq('teacher_id', user.id);

    if (assignmentError) {
      console.error('Teacher assignments error:', assignmentError.message);
      return null;
    }

    assignedClassIds = [
      ...new Set(
        (assignments || [])
          .map((assignment) => assignment.class_id)
          .filter(Boolean)
      ),
    ];

    // Migrate the old single-class assignment if no new assignments exist.
    if (assignedClassIds.length === 0 && user.assigned_class_id) {
      const { error: migrationError } = await supabase
        .from('teacher_class_assignments')
        .upsert(
          {
            school_id: SCHOOL_ID,
            teacher_id: user.id,
            class_id: user.assigned_class_id,
          },
          {
            onConflict: 'school_id,teacher_id,class_id',
            ignoreDuplicates: true,
          }
        );

      if (migrationError) {
        console.error(
          'Legacy class assignment migration error:',
          migrationError.message
        );
        return null;
      }

      assignedClassIds = [user.assigned_class_id];
    }

    if (assignedClassIds.length === 0) {
      return null;
    }
  }

  return {
    session,
    user,
    assignedClassIds,
  };
}

function canAccessAllClasses(role: string) {
  return [
    'super_admin',
    'school_admin',
    'head_teacher',
  ].includes(role);
}

function canAccessClass(requester: any, classId: string) {
  if (canAccessAllClasses(requester.user.role)) {
    return true;
  }

  return (
    requester.user.role === 'class_teacher' &&
    requester.assignedClassIds.includes(classId)
  );
}

// GET: Load students only from permitted classes.
export async function GET(request: NextRequest) {
  try {
    const requester = await getRequester(request);

    if (!requester) {
      return NextResponse.json(
        { error: 'Unauthorized, inactive account, or access not permitted.' },
        { status: 401 }
      );
    }

    const { searchParams } = new URL(request.url);
    const requestedClassId = searchParams.get('classId');
    const status = searchParams.get('status');
    const search = searchParams.get('search');

    let query = supabase
      .from('students')
      .select('*')
      .eq('school_id', SCHOOL_ID)
      .order('created_at', { ascending: false });

    if (requester.user.role === 'class_teacher') {
      if (
        requestedClassId &&
        requestedClassId !== 'all' &&
        !requester.assignedClassIds.includes(requestedClassId)
      ) {
        return NextResponse.json(
          { error: 'You can only access students in your assigned classes.' },
          { status: 403 }
        );
      }

      if (
        requestedClassId &&
        requestedClassId !== 'all'
      ) {
        query = query.eq('class_id', requestedClassId);
      } else {
        query = query.in('class_id', requester.assignedClassIds);
      }
    } else if (requestedClassId && requestedClassId !== 'all') {
      query = query.eq('class_id', requestedClassId);
    }

    if (status && status !== 'all') {
      query = query.eq('status', status);
    }

    if (search?.trim()) {
      const term = search.trim().replace(/[%,().]/g, '');

      if (term) {
        query = query.or(
          `first_name.ilike.%${term}%,last_name.ilike.%${term}%,admission_number.ilike.%${term}%`
        );
      }
    }

    const { data: students, error } = await query;

    if (error) {
      console.error('Fetch students error:', error.message);

      return NextResponse.json(
        { error: 'Failed to fetch students.' },
        { status: 500 }
      );
    }

    const classIds = [
      ...new Set(
        (students || []).map((student) => student.class_id)
      ),
    ];

    const classNames: Record<string, string> = {};

    if (classIds.length > 0) {
      const { data: classes, error: classError } = await supabase
        .from('classes')
        .select('id, name')
        .eq('school_id', SCHOOL_ID)
        .in('id', classIds);

      if (classError) {
        console.error('Fetch class names error:', classError.message);
      }

      for (const schoolClass of classes || []) {
        classNames[schoolClass.id] = schoolClass.name;
      }
    }

    const formattedStudents = await Promise.all(
      (students || []).map(async (student) => {
        let photoUrl = '';

        if (student.photo_url) {
          const { data: signedPhoto, error: photoError } =
            await supabase.storage
              .from('student-photos')
              .createSignedUrl(student.photo_url, 3600);

          if (!photoError && signedPhoto?.signedUrl) {
            photoUrl = signedPhoto.signedUrl;
          } else {
            console.error(
              'Student photo URL error:',
              photoError?.message
            );
          }
        }

        return {
          ...formatStudent(
            student,
            classNames[student.class_id] || ''
          ),
          photoUrl,
        };
      })
    );

    return NextResponse.json({
      students: formattedStudents,
      total: formattedStudents.length,
    });
  } catch (error) {
    console.error('Fetch students error:', error);

    return NextResponse.json(
      { error: 'Failed to fetch students.' },
      { status: 500 }
    );
  }
}

// POST: Register a student in an authorized class.
export async function POST(request: NextRequest) {
  try {
    const requester = await getRequester(request);

    if (!requester) {
      return NextResponse.json(
        { error: 'Unauthorized or access not permitted.' },
        { status: 401 }
      );
    }

    const body = await request.json();

    const {
      firstName,
      lastName,
      middleName,
      gender,
      dateOfBirth,
      classId,
      photoUrl,
      parentName,
      parentPhone,
      parentEmail,
      homeAddress,
      admissionNumber,
      admissionDate,
    } = body;

    if (
      !firstName?.trim() ||
      !lastName?.trim() ||
      !classId
    ) {
      return NextResponse.json(
        { error: 'First name, last name and class are required.' },
        { status: 400 }
      );
    }

    if (!canAccessClass(requester, classId)) {
      return NextResponse.json(
        { error: 'You can only register students in your assigned classes.' },
        { status: 403 }
      );
    }

    const { data: schoolClass, error: classError } = await supabase
      .from('classes')
      .select('id')
      .eq('id', classId)
      .eq('school_id', SCHOOL_ID)
      .maybeSingle();

    if (classError || !schoolClass) {
      return NextResponse.json(
        { error: 'Selected class was not found.' },
        { status: 400 }
      );
    }

    const finalAdmissionNumber =
      String(admissionNumber || '').trim() ||
      `HH-${new Date().getFullYear()}-${Date.now()}`;

    const { data: existingStudent, error: duplicateError } =
      await supabase
        .from('students')
        .select('id')
        .eq('school_id', SCHOOL_ID)
        .eq('admission_number', finalAdmissionNumber)
        .maybeSingle();

    if (duplicateError) {
      console.error('Admission number lookup error:', duplicateError);

      return NextResponse.json(
        { error: 'Unable to verify admission number.' },
        { status: 500 }
      );
    }

    if (existingStudent) {
      return NextResponse.json(
        { error: 'Admission number already exists.' },
        { status: 409 }
      );
    }

    const newStudent = {
      id: `std_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      school_id: SCHOOL_ID,
      admission_number: finalAdmissionNumber,
      first_name: firstName.trim(),
      last_name: lastName.trim(),
      middle_name: middleName || null,
      gender: gender || 'Male',
      date_of_birth: dateOfBirth || '2018-01-01',
      class_id: classId,
      photo_url: photoUrl || null,
      parent_name: parentName || '',
      parent_phone: parentPhone || '',
      parent_email: parentEmail || null,
      home_address: homeAddress || '',
      admission_date:
        admissionDate || new Date().toISOString().split('T')[0],
      status: 'active',
    };

    const { data: student, error } = await supabase
      .from('students')
      .insert(newStudent)
      .select('*')
      .single();

    if (error) {
      console.error('Create student error:', error.message);

      return NextResponse.json(
        { error: 'Failed to register student.' },
        { status: 500 }
      );
    }

    return NextResponse.json(
      {
        success: true,
        message: 'Student registered successfully.',
        student: formatStudent(student),
      },
      { status: 201 }
    );
  } catch (error) {
    console.error('Create student error:', error);

    return NextResponse.json(
      { error: 'Failed to register student.' },
      { status: 500 }
    );
  }
}

// PUT: Update a student only when the requester can access that class.
export async function PUT(request: NextRequest) {
  try {
    const requester = await getRequester(request);

    if (!requester) {
      return NextResponse.json(
        { error: 'Unauthorized or access not permitted.' },
        { status: 401 }
      );
    }

    const body = await request.json();
    const id = String(body.id || '').trim();

    if (!id) {
      return NextResponse.json(
        { error: 'Student ID is required.' },
        { status: 400 }
      );
    }

    const { data: existingStudent, error: findError } = await supabase
      .from('students')
      .select('*')
      .eq('id', id)
      .eq('school_id', SCHOOL_ID)
      .maybeSingle();

    if (findError || !existingStudent) {
      return NextResponse.json(
        { error: 'Student not found.' },
        { status: 404 }
      );
    }

    if (!canAccessClass(requester, existingStudent.class_id)) {
      return NextResponse.json(
        { error: 'You cannot update a student outside your assigned classes.' },
        { status: 403 }
      );
    }

    const newClassId =
      body.classId !== undefined
        ? String(body.classId).trim()
        : existingStudent.class_id;

    if (!newClassId) {
      return NextResponse.json(
        { error: 'A valid class is required.' },
        { status: 400 }
      );
    }

    if (!canAccessClass(requester, newClassId)) {
      return NextResponse.json(
        { error: 'You cannot move a student outside your assigned classes.' },
        { status: 403 }
      );
    }

    if (body.classId !== undefined) {
      const { data: schoolClass, error: classError } = await supabase
        .from('classes')
        .select('id')
        .eq('id', newClassId)
        .eq('school_id', SCHOOL_ID)
        .maybeSingle();

      if (classError || !schoolClass) {
        return NextResponse.json(
          { error: 'Selected class was not found.' },
          { status: 400 }
        );
      }
    }

    const updates: Record<string, any> = {
      updated_at: new Date().toISOString(),
    };

    const fields: Record<string, string> = {
      admissionNumber: 'admission_number',
      firstName: 'first_name',
      lastName: 'last_name',
      middleName: 'middle_name',
      gender: 'gender',
      dateOfBirth: 'date_of_birth',
      classId: 'class_id',
      photoUrl: 'photo_url',
      parentName: 'parent_name',
      parentPhone: 'parent_phone',
      parentEmail: 'parent_email',
      homeAddress: 'home_address',
      admissionDate: 'admission_date',
      status: 'status',
    };

    for (const [key, column] of Object.entries(fields)) {
      if (body[key] !== undefined) {
        updates[column] = body[key];
      }
    }

    if (body.admissionNumber !== undefined) {
      const admissionNumber = String(body.admissionNumber).trim();

      if (!admissionNumber) {
        return NextResponse.json(
          { error: 'Admission number cannot be empty.' },
          { status: 400 }
        );
      }

      const { data: duplicate, error: duplicateError } = await supabase
        .from('students')
        .select('id')
        .eq('school_id', SCHOOL_ID)
        .eq('admission_number', admissionNumber)
        .neq('id', id)
        .maybeSingle();

      if (duplicateError) {
        return NextResponse.json(
          { error: 'Unable to verify admission number.' },
          { status: 500 }
        );
      }

      if (duplicate) {
        return NextResponse.json(
          { error: 'Admission number already exists.' },
          { status: 409 }
        );
      }

      updates.admission_number = admissionNumber;
    }

    if (
      body.firstName !== undefined &&
      !String(body.firstName).trim()
    ) {
      return NextResponse.json(
        { error: 'First name cannot be empty.' },
        { status: 400 }
      );
    }

    if (
      body.lastName !== undefined &&
      !String(body.lastName).trim()
    ) {
      return NextResponse.json(
        { error: 'Last name cannot be empty.' },
        { status: 400 }
      );
    }

    if (body.firstName !== undefined) {
      updates.first_name = String(body.firstName).trim();
    }

    if (body.lastName !== undefined) {
      updates.last_name = String(body.lastName).trim();
    }

    const { data: student, error } = await supabase
      .from('students')
      .update(updates)
      .eq('id', id)
      .eq('school_id', SCHOOL_ID)
      .select('*')
      .maybeSingle();

    if (error) {
      console.error('Update student error:', error.message);

      return NextResponse.json(
        { error: 'Failed to update student.' },
        { status: 500 }
      );
    }

    if (!student) {
      return NextResponse.json(
        { error: 'Student not found.' },
        { status: 404 }
      );
    }

    return NextResponse.json({
      success: true,
      message: 'Student updated successfully.',
      student: formatStudent(student),
    });
  } catch (error) {
    console.error('Update student error:', error);

    return NextResponse.json(
      { error: 'Failed to update student.' },
      { status: 500 }
    );
  }
}

// DELETE: School Admin only. Deactivate instead of permanently deleting.
export async function DELETE(request: NextRequest) {
  try {
    const requester = await getRequester(request);

    if (!requester || requester.user.role !== 'school_admin') {
      return NextResponse.json(
        { error: 'Only the School Admin can deactivate student records.' },
        { status: 403 }
      );
    }

    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');

    if (!id) {
      return NextResponse.json(
        { error: 'Student ID is required.' },
        { status: 400 }
      );
    }

    const { data: student, error } = await supabase
      .from('students')
      .update({
        status: 'inactive',
        updated_at: new Date().toISOString(),
      })
      .eq('id', id)
      .eq('school_id', SCHOOL_ID)
      .select('id')
      .maybeSingle();

    if (error) {
      console.error('Deactivate student error:', error.message);

      return NextResponse.json(
        { error: 'Failed to deactivate student.' },
        { status: 500 }
      );
    }

    if (!student) {
      return NextResponse.json(
        { error: 'Student not found.' },
        { status: 404 }
      );
    }

    return NextResponse.json({
      success: true,
      message: 'Student deactivated successfully. Historical records have been preserved.',
    });
  } catch (error) {
    console.error('Deactivate student error:', error);

    return NextResponse.json(
      { error: 'Failed to deactivate student.' },
      { status: 500 }
    );
  }
}
